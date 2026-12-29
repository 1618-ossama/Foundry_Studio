// The private Bitcoin chain. Nothing changes it but this app, so it is read again after each action.
import { create } from 'zustand'
import { call } from '../backend'
import { errText } from '../lib/format'
import { key, sats, type Block, type Coin, type RawTx, type Tx } from './bitcoin-model'

export interface Status { path: string | null; version: string | null; running: boolean; people: string[]; kept: boolean }
export interface Person { name: string; coins: Coin[]; /** Rewards that need more blocks on top. */ immature: number }
interface State {
  status: Status | null
  height: number
  /** The newest first. */
  blocks: Block[]
  waiting: Tx[]
  people: Person[]
  /** Address to person. */
  owners: Record<string, string>
  busy: string | null
  error: { message: string; detail?: string } | null
}
const EMPTY = { height: 0, blocks: [], waiting: [], people: [], owners: {} }
export const useBitcoin = create<State>(() => ({ status: null, ...EMPTY, busy: null, error: null }))
const put = useBitcoin.setState
const now = useBitcoin.getState

export const ask = <T = unknown>(method: string, params: unknown = [], wallet?: string) => call<T>('bitcoin.call', { method, params, wallet })
const KEEP = 12

/** Runs one thing at a time and reads the chain again afterwards. */
export async function act(what: string, f: () => Promise<unknown>): Promise<boolean> {
  if (now().busy) return false
  put({ busy: what, error: null })
  try {
    await f()
    await read()
    return true
  } catch (e) {
    put({ error: { message: errText(e), detail: (e as { detail?: string }).detail } })
    // The node may be gone, or the action half done.
    await read().catch(() => {})
    return false
  } finally {
    put({ busy: null })
  }
}

async function read() {
  const status = await call<Status>('bitcoin.status')
  if (!status.running) return put({ status, ...EMPTY })
  const height = await ask<number>('getblockcount')
  const heights = Array.from({ length: Math.min(KEEP, height + 1) }, (_, i) => height - i)
  const [blocks, pool, lists, balances] = await Promise.all([
    Promise.all(heights.map(async (h) => ask<Block>('getblock', [await ask<string>('getblockhash', [h]), 3]))),
    ask<string[]>('getrawmempool'),
    Promise.all(status.people.map((p) => ask<{ txid: string; vout: number; amount: number; address: string; confirmations: number }[]>('listunspent', [0], p))),
    Promise.all(status.people.map((p) => ask<{ mine: { immature: number } }>('getbalances', [], p))),
  ])
  const waiting = await Promise.all(pool.map(async (id): Promise<Tx> => {
    const t = await ask<RawTx>('getrawtransaction', [id, 1])
    // Bitcoin Core tells what an input spends only once the transaction is in a block.
    const vin = await Promise.all(t.vin.map(async (i) => {
      const from = await ask<RawTx & { confirmations?: number }>('getrawtransaction', [i.txid, 1]), o = from.vout[i.vout!]
      return { ...i, prevout: { generated: from.vin[0].coinbase !== undefined, height: from.confirmations ? height - from.confirmations + 1 : 0, value: o.value, scriptPubKey: o.scriptPubKey } }
    }))
    return { ...t, vin, height: null }
  }))
  // Whose addresses these are, asking the wallets only about new ones.
  const seen = new Set([...blocks.flatMap((b) => b.tx), ...waiting].flatMap((t) => [...t.vout.map((o) => o.scriptPubKey.address), ...t.vin.map((i) => i.prevout?.scriptPubKey.address)]).filter((a): a is string => !!a))
  const owners = { ...now().owners }
  await Promise.all([...seen].filter((a) => !(a in owners)).map(async (a) => {
    const mine = await Promise.all(status.people.map((p) => ask<{ ismine: boolean }>('getaddressinfo', [a], p)))
    owners[a] = status.people[mine.findIndex((m) => m.ismine)] ?? ''
  }))
  // The wallets hide coins that a waiting transaction spends. They still exist until that is in a block.
  const taken: (Coin & { owner: string })[] = waiting.flatMap((t) => t.vin.filter((i) => i.prevout).map((i) => ({
    txid: i.txid!, vout: i.vout!, sats: sats(i.prevout!.value), address: i.prevout!.scriptPubKey.address ?? '', confirmations: waiting.some((w) => w.txid === i.txid) ? 0 : height - i.prevout!.height + 1, spentBy: t.txid, owner: owners[i.prevout!.scriptPubKey.address ?? ''],
  })))
  const people = status.people.map((name, i) => ({
    name, immature: sats(balances[i].mine.immature),
    coins: [...lists[i].map((c) => ({ txid: c.txid, vout: c.vout, sats: sats(c.amount), address: c.address, confirmations: c.confirmations })), ...taken.filter((c) => c.owner === name).map(({ owner: _, ...c }) => c)].sort((a, b) => b.sats - a.sats || key(a).localeCompare(key(b))),
  }))
  put({ status, height, blocks, waiting, people, owners })
}

export const refresh = () => act('Reading the chain', async () => {})
export const start = (fresh = false) => act(fresh ? 'Making a new chain' : 'Starting Bitcoin Core', async () => {
  put({ owners: {} })
  await call('bitcoin.start', { fresh })
})
export const stop = () => act('Stopping Bitcoin Core', () => call('bitcoin.stop'))
export const mineBlocks = (n: number) => act(n === 1 ? 'Mining a block' : `Mining ${n} blocks`, async () => ask('generatetoaddress', [n, await ask('getnewaddress', [], 'Miner')]))
/** Takes the newest block off the chain. Its transactions go back to waiting. */
export const undoBlock = () => act('Taking back a block', async () => ask('invalidateblock', [await ask('getbestblockhash')]))
export const everyTx = (s: Pick<State, 'blocks' | 'waiting'>): Tx[] => [...[...s.blocks].reverse().flatMap((b) => b.tx.map((t) => ({ ...t, height: b.height }))), ...s.waiting]
