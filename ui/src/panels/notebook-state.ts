// The notebook outlives the panel and the app: notes are work worth keeping.
import { create } from 'zustand'
import { call } from '../backend'
import { callTree, identify, rpc } from '../lib/chain'
import { errText } from '../lib/format'
import { get, set, shared, toast, useStore } from '../store'
import type { Contract, RpcReceipt } from '../types'
import { fromFile, type FileContract, type Item } from './notebook-model'
import { framesOf } from './tx-data'

interface Notebook {
  title: string
  notes: string
  items: Item[]
  /** Set by an imported fork experiment, whose node may not know it was one. */
  forkBlock: number | null
  reading: boolean
}
export const EMPTY: Notebook = { title: '', notes: '', items: [], forkBlock: null, reading: false }
export const useNotebook = create<Notebook>(() => EMPTY)

let timer: ReturnType<typeof setTimeout>
void call<Partial<Notebook> | null>('store.get', { key: 'notebook' })
  .then((saved) => {
    if (saved && useNotebook.getState() === EMPTY) useNotebook.setState({ ...saved, forkBlock: null })
  })
  .catch(() => {})
  .finally(() =>
    useNotebook.subscribe((s) => {
      clearTimeout(timer)
      timer = setTimeout(() => void call('store.set', { key: 'notebook', value: s }).catch((e) => toast('error', `The notebook was not saved: ${errText(e)}`)), 500)
    }),
  )

// The fork block is that of the node the experiment was loaded into, and of no other.
useStore.subscribe((s, p) => {
  if (s.node.url !== p.node.url && useNotebook.getState().forkBlock !== null) useNotebook.setState({ forkBlock: null })
})

/** The project's and imported contracts behind the listed transactions and the labelled addresses. */
export async function involved(items: Item[]): Promise<Contract[]> {
  const addresses = new Set(Object.entries(get().labels).flatMap(([a, l]) => (l.contract ? [a] : [])))
  for (const { hash } of items) {
    // A hash that is not on the chain is left for the export to report.
    const [receipt, root] = await Promise.all([rpc<RpcReceipt | null>('eth_getTransactionReceipt', hash), callTree(hash).catch(() => undefined)])
    for (const a of [root?.to, receipt?.contractAddress, ...(root ? framesOf(root).map((f) => f.to) : [])]) if (a) addresses.add(a.toLowerCase())
  }
  const found = await Promise.all([...addresses].map((a) => identify(a as `0x${string}`).catch(() => undefined)))
  // What a name of the user's stands for goes along too, though the code at that address is another.
  found.push(...Object.values(get().labels).filter((l) => l.kept).map(shared.of))
  // The built-in lab contracts are in every Studio already.
  return [...new Set(found.filter((c): c is Contract => !!c && !c.lab && !!c.deployedBytecode))]
}

export interface Summary {
  stamp: string; bytes: number; title: string; notes: string; createdAt: number; anvil: string
  chainId: number; hardfork: string | null; fork: { block: number } | null; head: { number: number }; history: 'listed' | 'all'
  transactions: (Item & { block: number })[]; labels: number; contracts: string[]; sources: string[]
}
interface Loaded {
  url: string; title: string; notes: string; forkBlock: number | null; transactions: Item[]
  labels: { address: string; name: string; contract?: string; lab?: boolean }[]
  contracts: FileContract[]; sources: Record<string, string>
}

export async function loadExperiment(path: string, stamp: string, forkUrl: string) {
  const before = get().accounts
  const r = await call<Loaded>('experiment.load', { path, stamp, forkUrl: forkUrl || null })
  // The store clears labels for a new node and then names its accounts; ours go on top of that.
  await new Promise<void>((done, fail) => {
    const ready = () => get().node.url === r.url && get().accounts !== before && get().accounts.length > 0
    if (ready()) return done()
    const timeout = setTimeout(() => { stop(); fail(new Error('The experiment is loaded, but the node did not answer. Try loading it again.')) }, 15_000)
    const stop = useStore.subscribe(() => {
      if (!ready()) return
      clearTimeout(timeout)
      stop()
      done()
    })
  })
  set((s) => ({
    imported: fromFile(r.contracts, r.sources),
    // A new list makes `identify` look again at code it could not name before.
    contracts: [...s.contracts],
    labels: { ...s.labels, ...Object.fromEntries(r.labels.map(({ address, ...l }) => [address.toLowerCase(), l])) },
    selectedTx: r.transactions[0]?.hash ?? null,
    debugTarget: null,
  }))
  useNotebook.setState({ title: r.title, notes: r.notes, items: r.transactions.map(({ hash, note }) => ({ hash, note })), forkBlock: r.forkBlock, reading: true })
}
