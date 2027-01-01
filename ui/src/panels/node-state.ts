// Node panel state that must outlive the panel, and the chain operations that take several calls.
import { create } from 'zustand'
import { call } from '../backend'
import { rpc } from '../lib/chain'
import { upgrade } from '../lib/upgrades'
import { get, set, toast, useStore } from '../store'
import type { Hex } from '../types'

/** AnvilConfig as typed into the form: blank means Anvil's default. */
export const FIELDS = ['port', 'chainId', 'accounts', 'balance', 'blockTime', 'gasLimit', 'baseFee', 'hardfork', 'forkUrl', 'forkBlock', 'mnemonic'] as const
export type Draft = Record<(typeof FIELDS)[number], string>
export const BLANK = Object.fromEntries(FIELDS.map((f) => [f, ''])) as Draft

/** Base fee is typed in gwei and sent in wei; everything else is sent as typed. */
export function toConfig(d: Draft): { config: Record<string, string | number>; errors: Partial<Draft> } {
  const config: Record<string, string | number> = {}
  const errors: Partial<Draft> = {}
  for (const f of FIELDS) {
    const text = d[f].trim()
    if (!text) continue
    const n = Number(text)
    if (f === 'hardfork' || f === 'mnemonic') config[f] = text
    else if (f === 'forkUrl') {
      if (/^https?:\/\/\S+$/.test(text)) config[f] = text
      else errors[f] = 'Must start with http:// or https://'
    } else if (f === 'blockTime') {
      if (n > 0) config[f] = n
      else errors[f] = 'Seconds, more than 0'
    } else if (f === 'baseFee') {
      if (n >= 0 && n <= 1e6) config[f] = Math.round(n * 1e9)
      else errors[f] = 'Gwei, from 0 to 1,000,000'
    } else if (!Number.isSafeInteger(n) || n < 0) errors[f] = 'Whole number'
    else if (f === 'port' && (n < 1 || n > 65535)) errors[f] = 'From 1 to 65535'
    else config[f] = n
  }
  return { config, errors }
}

export const BUILT_IN: { name: string; draft: Partial<Draft> }[] = [
  { name: 'Defaults (mine on every transaction)', draft: {} },
  { name: 'Congested network (12 s blocks, high base fee)', draft: { blockTime: '12', baseFee: '100', gasLimit: '15000000' } },
  { name: 'Mainnet pace (12 s blocks)', draft: { blockTime: '12' } },
  { name: 'Small blocks (2M gas limit)', draft: { gasLimit: '2000000', blockTime: '4' } },
  { name: 'Free gas (zero base fee)', draft: { baseFee: '0' } },
  // Its largest contract takes 100 million gas for the code alone.
  { name: `${upgrade('amsterdam')!.name} (new rules, blocks of 200M gas)`, draft: { hardfork: 'amsterdam', gasLimit: '200000000' } },
]

export interface Snapshot { id: Hex; name: string; block: number }
export const useNode = create<{ draft: Draft; snapshots: Snapshot[]; impersonated: Hex[] }>(() => ({ draft: BLANK, snapshots: [], impersonated: [] }))

// Snapshots and impersonation live in the node process.
useStore.subscribe((s, p) => {
  if (!s.node.running || s.node.url !== p.node.url) {
    const n = useNode.getState()
    if (n.snapshots.length || n.impersonated.length) useNode.setState({ snapshots: [], impersonated: [] })
  }
})

const blockNumber = async () => Number(await rpc<Hex>('eth_blockNumber'))

export async function takeSnapshot(name: string) {
  const block = await blockNumber()
  const id = await rpc<Hex>('evm_snapshot')
  useNode.setState((s) => ({ snapshots: [...s.snapshots, { id, name: name || `Block ${block}`, block }] }))
}

/** Reverting consumes the snapshot and every later one, so it is taken again; later ones are gone. */
export async function revertSnapshot(snap: Snapshot): Promise<number> {
  const all = useNode.getState().snapshots
  const at = all.indexOf(snap)
  if (!(await rpc<boolean>('evm_revert', snap.id))) {
    useNode.setState({ snapshots: all.filter((s) => s !== snap) })
    throw new Error(`The node no longer has the snapshot "${snap.name}". Take a new one.`)
  }
  const id = await rpc<Hex>('evm_snapshot')
  useNode.setState({ snapshots: [...all.slice(0, at), { ...snap, id }] })
  return all.length - at - 1
}

export type Mining = { mode: 'auto' } | { mode: 'manual' } | { mode: 'interval'; seconds: number }
export async function readMining(): Promise<Mining> {
  const [auto, seconds] = await Promise.all([rpc<boolean>('anvil_getAutomine'), rpc<number | null>('anvil_getIntervalMining')])
  return seconds ? { mode: 'interval', seconds } : { mode: auto ? 'auto' : 'manual' }
}
export async function setMining(m: Mining) {
  if (m.mode === 'interval') await rpc('evm_setIntervalMining', m.seconds)
  else {
    // Anvil keeps mining on the interval until it is explicitly cleared.
    await rpc('evm_setIntervalMining', 0)
    await rpc('evm_setAutomine', m.mode === 'auto')
  }
}

// ---- scenarios ----

export interface ScenarioRef { key: string; name: string; block: number; at: number }
export const listScenarios = async () => (await call<ScenarioRef[] | null>('store.get', { key: 'scenarios' })) ?? []

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50)

/** Anvil refuses a larger request, so a larger state could be saved but never loaded. */
const MAX_STATE = 2_000_000

export async function saveScenario(name: string): Promise<ScenarioRef[]> {
  const key = slug(name)
  if (!key) throw new Error('Name the scenario using letters or digits.')
  // With history, transactions can still be debugged after loading. It is one copy of the state per block.
  let state = await rpc<Hex>('anvil_dumpState', true)
  if (state.length > MAX_STATE) {
    state = await rpc<Hex>('anvil_dumpState')
    if (state.length > MAX_STATE) throw new Error('This chain is too large to save as a scenario. Export it as an experiment from the Notebook panel.')
    toast('info', 'Saved without history: its transactions cannot be debugged after loading. The Notebook panel exports them with history.')
  }
  const ref = { key, name: name.trim(), block: await blockNumber(), at: Date.now() }
  await call('store.set', { key: `scenario-${key}`, value: { state, labels: get().labels } })
  const index = [...(await listScenarios()).filter((s) => s.key !== key), ref]
  await call('store.set', { key: 'scenarios', value: index })
  return index
}

export async function loadScenario(ref: ScenarioRef) {
  const saved = await call<{ state: Hex; labels: ReturnType<typeof get>['labels'] } | null>('store.get', { key: `scenario-${ref.key}` })
  if (!saved?.state) throw new Error(`The saved data for "${ref.name}" is missing. Delete it and save again.`)
  const mining = await readMining()
  // Loading merges into the current state, so start from a clean chain.
  await rpc('anvil_reset')
  try {
    if (!(await rpc<boolean>('anvil_loadState', saved.state))) throw new Error('Anvil refused the saved state.')
  } finally {
    await setMining(mining)
    useNode.setState({ snapshots: [] })
  }
  set((s) => ({ labels: { ...s.labels, ...saved.labels } }))
}

export async function deleteScenario(ref: ScenarioRef): Promise<ScenarioRef[]> {
  const index = (await listScenarios()).filter((s) => s.key !== ref.key)
  await call('store.set', { key: 'scenarios', value: index })
  await call('store.set', { key: `scenario-${ref.key}`, value: null })
  return index
}
