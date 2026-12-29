// The extra chains and the bridge between two of them. Everything here is a real transaction on a
// real Anvil; the validators and the relayer are the only parts that run off chain.
import { decodeErrorResult, decodeFunctionResult, encodeDeployData, encodeFunctionData, encodeAbiParameters, keccak256, encodeEventTopics, decodeEventLog, type Abi, type AbiFunction, type Address, type Hex } from 'viem'
import { create } from 'zustand'
import { BackendError, call, on } from '../backend'
import bridge from '../lab/bridge.json'
import { errText, wad } from '../lib/format'
import { nextStep, attest, type BridgeMessage, type Seen, type Side } from './net-model'

export interface Chain { id: number; name: string; chainId: number; url: string | null }
export interface Block { number: number; hash: Hex; txs: number }
export interface SideState { chain: number; bridge: Address; token: Address; deployedAt: number }
export interface SideData { head: number; blocks: Block[]; alice: bigint; /** Held by the vault (A), or wCOIN supply (B). */ total: bigint }
export interface Entry { at: number; ok: boolean; title: string; detail: string }
interface State {
  chains: Chain[]
  heads: Record<number, number>
  sides: Record<Side, SideState> | null
  data: Record<Side, SideData> | null
  messages: Seen[]
  checks: { replay: boolean; signatures: boolean }
  confirmations: number
  auto: boolean
  busy: string | null
  log: Entry[]
  /** Why there is no bridge any more. */
  lost: string | null
}
const FRESH = { sides: null, data: null, messages: [], checks: { replay: true, signatures: true }, auto: false, log: [] }
export const useNet = create<State>(() => ({ chains: [], heads: {}, confirmations: 2, busy: null, lost: null, ...FRESH }))
const set = useNet.setState, get = useNet.getState

const E = 10n ** 18n
const ABI = { token: bridge.Token.abi as Abi, A: bridge.BridgeVault.abi as Abi, B: bridge.BridgeMinter.abi as Abi }
const ERRORS = [...ABI.A, ...ABI.B].filter((i) => i.type === 'error')
export const other = (s: Side): Side => (s === 'A' ? 'B' : 'A')

const rpc = <T = any>(id: number, method: string, ...params: unknown[]) => call<T>('networks.rpc', { id, method, params })
/** Anvil's unlocked accounts: the same on every chain. */
let people: Record<'deployer' | 'alice' | 'relayer', Address> & { validators: Address[] }

async function sendTx(chain: number, tx: { from: Address; to?: Address; data: Hex }) {
  const hash = await rpc<Hex>(chain, 'eth_sendTransaction', tx)
  for (let i = 0; i < 200; i++) {
    const r = await rpc(chain, 'eth_getTransactionReceipt', hash)
    if (r) {
      if (r.status !== '0x1') throw new Error('The transaction reverted.')
      return r as { contractAddress: Address; blockNumber: Hex }
    }
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error('The transaction was not mined.')
}
const write = (chain: number, to: Address, abi: Abi, functionName: string, args: unknown[], from = people.deployer) =>
  sendTx(chain, { from, to, data: encodeFunctionData({ abi, functionName, args }) })
async function read<T>(chain: number, to: Address, abi: Abi, functionName: string, args: unknown[] = []) {
  const data = await rpc<Hex>(chain, 'eth_call', { to, data: encodeFunctionData({ abi, functionName, args }) }, 'latest')
  return decodeFunctionResult({ abi, functionName, data }) as T
}

export async function loadChains() {
  const chains = await call<Chain[]>('networks.status')
  adoptChains(chains)
  return chains
}
function adoptChains(chains: Chain[]) {
  const { sides } = get()
  const gone = sides && (['A', 'B'] as const).find((s) => !chains.some((c) => c.id === sides[s].chain))
  set(gone ? { chains, ...FRESH, lost: `Chain ${gone} of the bridge was stopped. Deploy the bridge again to continue.` } : { chains })
}
on('networks:changed', adoptChains)

export const addChain = (chainId?: number) => call('networks.start', chainId ? { chainId } : {})
export const stopChain = (id?: number) => call('networks.stop', id === undefined ? {} : { id })
export const mine = async (chain: number) => {
  await rpc(chain, 'anvil_mine', '0x1')
  await refresh()
}

/** One action at a time: they read what the previous one wrote. */
async function act<T>(what: string, f: () => Promise<T>): Promise<T | undefined> {
  if (get().busy) return
  set({ busy: what })
  try {
    return await f()
  } finally {
    set({ busy: null })
  }
}

export const deploy = () => act('Deploying', async () => {
  set({ ...FRESH, lost: null })
  const running = await loadChains()
  const chains: Chain[] = []
  for (const side of ['A', 'B']) {
    const name = `Chain ${side}`
    chains.push(running.find((c) => c.name === name && c.url) ?? (await call<Chain>('networks.start', { name })))
  }
  await loadChains()
  const [a, b] = chains
  const accounts = await rpc<Address[]>(a.id, 'eth_accounts')
  people = { deployer: accounts[0], alice: accounts[1], relayer: accounts[8], validators: accounts.slice(5, 8) }
  const create = async (chain: number, abi: Abi, bytecode: string, args: unknown[]) =>
    (await sendTx(chain, { from: people.deployer, data: encodeDeployData({ abi, bytecode: bytecode as Hex, args }) })).contractAddress
  const coin = await create(a.id, ABI.token, bridge.Token.bytecode, ['COIN', people.deployer])
  await write(a.id, coin, ABI.token, 'mint', [people.alice, 1000n * E])
  const vault = await create(a.id, ABI.A, bridge.BridgeVault.bytecode, [coin, people.validators, 2n])
  const minter = await create(b.id, ABI.B, bridge.BridgeMinter.bytecode, [people.validators, 2n])
  const wrapped = await read<Address>(b.id, minter, ABI.B, 'token')
  await write(a.id, vault, ABI.A, 'connect', [BigInt(b.chainId), minter])
  await write(b.id, minter, ABI.B, 'connect', [BigInt(a.chainId), vault])
  const head = async (id: number) => Number(await rpc(id, 'eth_blockNumber'))
  set({
    sides: {
      A: { chain: a.id, bridge: vault, token: coin, deployedAt: await head(a.id) },
      B: { chain: b.id, bridge: minter, token: wrapped, deployedAt: await head(b.id) },
    },
  })
  await readAll()
})

const sides = () => {
  const s = get().sides
  if (!s) throw new Error('Deploy the bridge first.')
  return s
}

const eventTopic = (name: 'Sent' | 'Received') => encodeEventTopics({ abi: ABI.A, eventName: name })[0]
async function events(side: SideState, name: 'Sent' | 'Received') {
  const logs = await rpc<{ topics: [Hex, ...Hex[]]; data: Hex; blockNumber: Hex }[]>(side.chain, 'eth_getLogs', { address: side.bridge, topics: [eventTopic(name)], fromBlock: '0x0', toBlock: 'latest' })
  return logs.map((l) => {
    const { args } = decodeEventLog({ abi: ABI.A, data: l.data, topics: l.topics }) as unknown as { args: { id: Hex; message: BridgeMessage } }
    return { ...args, block: Number(l.blockNumber) }
  })
}

/** Reads both chains again. The messages keep what a reorg has since removed, to show that it did. */
async function readAll() {
  const s = get().sides
  const heads: Record<number, number> = {}
  await Promise.all(get().chains.filter((c) => c.url).map(async (c) => (heads[c.id] = Number(await rpc(c.id, 'eth_blockNumber')))))
  if (!s) return set({ heads })
  const sent = { A: await events(s.A, 'Sent'), B: await events(s.B, 'Sent') }
  const received = { A: await events(s.A, 'Received'), B: await events(s.B, 'Received') }
  const data = {} as Record<Side, SideData>
  for (const side of ['A', 'B'] as const) {
    const { chain, token, bridge: at } = s[side]
    const head = Number(await rpc(chain, 'eth_blockNumber'))
    const blocks: Block[] = []
    for (let n = head; n >= Math.max(0, head - 5); n--) {
      const b = await rpc(chain, 'eth_getBlockByNumber', `0x${n.toString(16)}`, false)
      blocks.push({ number: n, hash: b.hash, txs: b.transactions.length })
    }
    const alice = await read<bigint>(chain, token, ABI.token, 'balanceOf', [people.alice])
    const total = side === 'A' ? await read<bigint>(chain, token, ABI.token, 'balanceOf', [at]) : await read<bigint>(chain, token, ABI.token, 'totalSupply')
    data[side] = { head, blocks, alice, total }
  }
  const known = new Map(get().messages.map((m) => [m.id, m]))
  for (const from of ['A', 'B'] as const)
    for (const e of sent[from]) if (!known.has(e.id)) known.set(e.id, { id: e.id, from, message: e.message, block: e.block, signatures: null, delivered: 0, processed: false })
  // What the destination accepted without anyone having sent it.
  for (const to of ['A', 'B'] as const)
    for (const e of received[to]) if (!known.has(e.id)) known.set(e.id, { id: e.id, from: other(to), message: e.message, block: null, signatures: [], delivered: 0, processed: false })
  const messages = await Promise.all([...known.values()].map(async (m) => {
    const to = other(m.from)
    return {
      ...m,
      block: sent[m.from].find((e) => e.id === m.id)?.block ?? null,
      delivered: received[to].filter((e) => e.id === m.id).length,
      processed: await read<boolean>(s[to].chain, s[to].bridge, ABI[to], 'processed', [m.id]),
    }
  }))
  // A redeploy or a stopped chain in the meantime makes all of this stale.
  if (get().sides === s) set({ heads, data, messages })
}

// One read at a time, and always one that starts after the call: a read already under way may be stale.
let reading: Promise<void> = Promise.resolve()
export const refresh = () => (reading = reading.catch(() => {}).then(readAll))

const note = (ok: boolean, title: string, detail: string) => set((s) => ({ log: [{ at: (s.log[0]?.at ?? 0) + 1, ok, title, detail }, ...s.log].slice(0, 40) }))

const CHECK: Record<string, string> = {
  AlreadyProcessed: 'Check: the destination records the id of every message it accepts and refuses it a second time.',
  NotEnoughSignatures: 'Check: two of the three validators must have signed exactly this message.',
  BadSignature: 'Check: signatures cover every field, so changing one makes them recover to strangers, out of order.',
  NotForThisBridge: 'Check: the message names its destination chain and bridge.',
  UnknownSource: 'Check: the destination only accepts messages from its own peer.',
}

/** Submits a message to the destination as the relayer. A refusal is a result, not a failure. */
async function submit(from: Side, m: BridgeMessage, signatures: Hex[], title: string, gain: string) {
  const to = other(from), side = sides()[to]
  const data = encodeFunctionData({ abi: ABI[to], functionName: 'deliver', args: [m, signatures] })
  try {
    // A call first: it returns the reason for a refusal without spending a transaction on it.
    await rpc(side.chain, 'eth_call', { from: people.relayer, to: side.bridge, data }, 'latest')
    await sendTx(side.chain, { from: people.relayer, to: side.bridge, data })
    note(true, `${title}: accepted by chain ${to}`, gain)
  } catch (e) {
    const raw = e instanceof BackendError && typeof e.data === 'string' && e.data.startsWith('0x') ? (e.data as Hex) : null
    let name = ''
    try {
      name = raw ? decodeErrorResult({ abi: ERRORS, data: raw }).errorName : ''
    } catch {
      /* not one of the bridge's errors */
    }
    if (!name) throw e
    note(false, `${title}: rejected with ${name}`, CHECK[name] ?? errText(e))
  }
}

/** Asks each validator. An honest one reads the source chain itself before it signs. */
async function collect(m: Seen): Promise<Hex[]> {
  const source = sides()[m.from]
  const signatures: { signer: Address; signature: Hex }[] = []
  for (const signer of people.validators) {
    const found = (await events(source, 'Sent')).find((e) => e.id === m.id)
    const head = Number(await rpc(source.chain, 'eth_blockNumber'))
    if (attest({ ...m, block: found?.block ?? null }, head, get().confirmations) !== 'sign') continue
    signatures.push({ signer, signature: await rpc<Hex>(sides()[other(m.from)].chain, 'eth_sign', signer, m.id) })
  }
  return signatures.sort((x, y) => (BigInt(x.signer) < BigInt(y.signer) ? -1 : 1)).map((s) => s.signature)
}
const patch = (id: Hex, p: Partial<Seen>) => set((s) => ({ messages: s.messages.map((m) => (m.id === id ? { ...m, ...p } : m)) }))

export const describe = (from: Side, m: BridgeMessage) => `${from === 'A' ? 'Lock' : 'Burn'} of ${wad(m.amount)} #${m.nonce}`

/** One move of the relayer: collect signatures for a message, or deliver a signed one. */
export const step = () => act('Relaying', async () => {
  await refresh()
  const { messages, data, confirmations } = get()
  const next = data && nextStep(messages, { A: data.A.head, B: data.B.head }, confirmations)
  if (!next) return false
  const { m, action } = next
  if (action === 'sign') {
    const signatures = await collect(m)
    if (signatures.length) {
      patch(m.id, { signatures })
      note(true, `${describe(m.from, m.message)}: signed by ${signatures.length} validators`, `Each saw it on chain ${m.from} with at least ${confirmations} blocks on top.`)
    }
  } else await submit(m.from, m.message, m.signatures!, describe(m.from, m.message), `${wad(m.message.amount)} ${other(m.from) === 'B' ? 'wCOIN minted' : 'COIN released'} to Alice.`)
  await refresh()
  return true
})

export const transfer = (from: Side, amount: bigint) => act(from === 'A' ? 'Locking' : 'Burning', async () => {
  const s = sides()[from]
  if (from === 'A') await write(s.chain, s.token, ABI.token, 'approve', [s.bridge, amount], people.alice)
  const data = encodeFunctionData({ abi: ABI[from], functionName: from === 'A' ? 'lock' : 'burn', args: [people.alice, amount] })
  await sendTx(s.chain, { from: people.alice, to: s.bridge, data })
  await refresh()
})

export const replay = (m: Seen) => act('Replaying', async () => {
  await submit(m.from, m.message, m.signatures ?? [], `Replay of ${describe(m.from, m.message)}`, 'The same message paid out a second time.')
  await refresh()
})

export const alter = (m: Seen) => act('Lying', async () => {
  const forged = { ...m.message, amount: m.message.amount * 10n }
  await submit(m.from, forged, m.signatures ?? [], `Relayer changes ${wad(m.message.amount)} to ${wad(forged.amount)}`, 'The destination paid ten times what was sent.')
  await refresh()
})

export const invent = () => act('Lying', async () => {
  const s = sides(), chains = get().chains
  const chainId = (side: Side) => BigInt(chains.find((c) => c.id === s[side].chain)!.chainId)
  const message: BridgeMessage = { fromChain: chainId('A'), fromBridge: s.A.bridge, toChain: chainId('B'), toBridge: s.B.bridge, nonce: 1000n + BigInt(get().log.length), recipient: people.alice, amount: 500n * E }
  const idOf = ABI.B.find((i) => i.type === 'function' && i.name === 'idOf') as AbiFunction
  const id = keccak256(encodeAbiParameters(idOf.inputs, [message]))
  // The validators are asked like for any message, find nothing on chain A, and the relayer is left with its own signature.
  const honest = await collect({ id, from: 'A', message, block: null, signatures: null, delivered: 0, processed: false })
  const own = await rpc<Hex>(s.B.chain, 'eth_sign', people.relayer, id)
  await submit('A', message, [...honest, own], 'Relayer invents a lock of 500', 'wCOIN was minted with nothing locked for it.')
  await refresh()
})

export const setChecks = (checks: State['checks']) => act('Switching checks', async () => {
  const s = sides()
  for (const side of ['A', 'B'] as const) await write(s[side].chain, s[side].bridge, ABI[side], 'setChecks', [checks.replay, checks.signatures])
  set({ checks })
  await refresh()
})

/** Replaces the last `depth` blocks with empty ones: what was in them never happened. */
export const reorg = (side: Side, depth: number) => act('Reorganising', async () => {
  const s = sides()[side]
  const head = Number(await rpc(s.chain, 'eth_blockNumber'))
  if (depth > head - s.deployedAt) throw new Error(`Only ${head - s.deployedAt} blocks on chain ${side} came after the bridge was set up. Reorg at most that many.`)
  await rpc(s.chain, 'anvil_reorg', depth, [])
  note(true, `Chain ${side} reorganised`, `The last ${depth} ${depth === 1 ? 'block was' : 'blocks were'} replaced by empty ones.`)
  await refresh()
})

export const setConfirmations = (confirmations: number) => set({ confirmations })
export const setAuto = (auto: boolean) => set({ auto })
