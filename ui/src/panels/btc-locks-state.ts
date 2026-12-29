// The coins of the Locks panel. They are kept with the chain they are on: its first block tells it apart,
// and the keys and coins of an earlier chain are thrown away.
import { bytesToHex, hexToBytes } from '@noble/curves/abstract/utils'
import { create } from 'zustand'
import { call } from '../backend'
import { errText } from '../lib/format'
import { amount, btc, explain, type RawTx } from './bitcoin-model'
import { act, ask, useBitcoin } from './bitcoin-state'
import { AGE, AHEAD, build, keysFrom, lockOf, WAYS, type Coin, type Item, type Kind, type Way } from './btc-locks-conditions'

const VALUE = 1_000_000
export const FEE = 1000

export type Status = { state: 'unspent'; confirmations: number } | { state: 'waiting' } | { state: 'spent' }
export interface Result { hex: string; tx: RawTx; items: Item[]; witnessBytes: number; ok: boolean; reason?: string; height: number; sent?: boolean }
export interface Size { id: string; items: number; witnessBytes: number; vsize: number }
interface Saved { chain: string; seed: string; coins: Partial<Record<Kind, Coin>> }
interface State {
  saved: Saved | null
  status: Partial<Record<Kind, Status>>
  results: Record<string, Result>
  sizes: Size[]
  error: string | null
}
export const useLocks = create<State>(() => ({ saved: null, status: {}, results: {}, sizes: [], error: null }))
const put = useLocks.setState
const now = useLocks.getState
const save = (saved: Saved) => call('store.set', { key: 'btc-locks', value: saved })
const fail = (e: unknown) => put({ error: errText(e) })

async function statusOf(c: Coin): Promise<Status> {
  const out = await ask<{ confirmations: number } | null>('gettxout', [c.txid, c.vout, true])
  if (out) return { state: 'unspent', confirmations: out.confirmations }
  const [by] = await ask<{ spendingtxid?: string }[]>('gettxspendingprevout', [[{ txid: c.txid, vout: c.vout }]])
  return { state: by?.spendingtxid ? 'waiting' : 'spent' }
}

let turn = 0
/** Reads what there is for the chain the node is on. */
export async function load() {
  const mine = ++turn
  try {
    const chain = await ask<string>('getblockhash', [1])
    let saved = now().saved
    if (saved?.chain !== chain) {
      const kept = await call<Saved | null>('store.get', { key: 'btc-locks' })
      saved = kept?.chain === chain ? kept : { chain, seed: bytesToHex(crypto.getRandomValues(new Uint8Array(32))), coins: {} }
      if (saved !== kept) await save(saved)
      if (mine !== turn) return
      put({ saved, status: {}, results: {}, sizes: [] })
    }
    const status = Object.fromEntries(await Promise.all(Object.entries(saved.coins).map(async ([kind, c]) => [kind, await statusOf(c)])))
    if (mine === turn) put({ status, error: null })
  } catch (e) {
    if (mine === turn) fail(e)
  }
}

/** The height the script of a new coin would name now. */
export const plannedLock = (height: number) => height + AHEAD

export const createCoin = (kind: Kind) => act('Creating the coin', async () => {
  const saved = now().saved
  if (!saved) return
  const keys = keysFrom(saved.seed), lock = plannedLock(useBitcoin.getState().height)
  const { address, script } = lockOf(kind, keys, lock)
  const txid = await ask<string>('sendtoaddress', [address, amount(VALUE)], 'Alice')
  const funding = await ask<RawTx>('getrawtransaction', [txid, 1])
  const vout = funding.vout.findIndex((o) => o.scriptPubKey.hex === bytesToHex(script))
  const next = { ...saved, coins: { ...saved.coins, [kind]: { txid, vout, sats: VALUE, lock } } }
  await save(next)
  put((s) => ({ saved: next, results: Object.fromEntries(Object.entries(s.results).filter(([k]) => !k.startsWith(`${kind}:`))), status: { ...s.status, [kind]: undefined }, sizes: kind === 'tap' ? [] : s.sizes }))
  await ask('generatetoaddress', [1, await ask('getnewaddress', [], 'Miner')])
}).then(load)

const payScripts = new Map<string, string>()
async function payTo(who: string) {
  const id = `${now().saved!.chain}:${who}`
  if (!payScripts.has(id)) payScripts.set(id, (await ask<{ scriptPubKey: string }>('getaddressinfo', [await ask('getnewaddress', [], who)], who)).scriptPubKey)
  return hexToBytes(payScripts.get(id)!)
}

async function spend(kind: Kind, way: Way) {
  const { saved } = now(), coin = saved!.coins[kind]!, height = await ask<number>('getblockcount')
  const made = build(kind, way, coin, keysFrom(saved!.seed), height, await payTo(way.to), FEE)
  const tx = await ask<RawTx>('decoderawtransaction', [made.hex])
  return { made, tx, height }
}

/** Builds and signs the transaction of one way, and asks the node whether it would take it. */
export async function attempt(kind: Kind, way: Way) {
  put({ error: null })
  try {
    const { made, tx, height } = await spend(kind, way)
    const script = bytesToHex(made.spent.script), { asm } = await ask<{ asm: string }>('decodescript', [script])
    const [r] = await ask<{ allowed?: boolean; 'reject-reason'?: string }[]>('testmempoolaccept', [[made.hex]])
    // Enough about what it spends for the script stepper.
    const prevout = { generated: false, height: 0, value: made.spent.sats / 1e8, scriptPubKey: { hex: script, asm, type: '' } }
    const result: Result = { hex: made.hex, tx: { ...tx, hex: made.hex, vin: [{ ...tx.vin[0], prevout }] }, items: made.items, witnessBytes: made.witnessBytes, ok: !!r.allowed, reason: r['reject-reason'], height }
    put((s) => ({ results: { ...s.results, [`${kind}:${way.id}`]: result } }))
    await load()
  } catch (e) {
    fail(e)
  }
}

export const send = (kind: Kind, way: Way) => act('Sending', async () => {
  const id = `${kind}:${way.id}`, result = now().results[id]
  await ask('sendrawtransaction', [result.hex])
  put((s) => ({ results: { ...s.results, [id]: { ...result, sent: true } } }))
}).then(load)

/** The three Taproot spends that work, signed, to compare what each shows and weighs. */
export async function measure() {
  try {
    const sizes = await Promise.all(WAYS.tap.filter((w) => !w.why).map(async (w) => {
      const { made, tx } = await spend('tap', w)
      return { id: w.id, items: made.items.length, witnessBytes: made.witnessBytes, vsize: tx.vsize }
    }))
    put({ sizes })
  } catch (e) {
    fail(e)
  }
}

/** What Bitcoin Core's reason means here. `way` says more where the script is what refuses it. */
export function inWords(reason: string, way: Way): string {
  if (/non-BIP68-final/.test(reason)) return `The coin is not old enough. It has to have ${AGE} confirmations before this input can be in the next block.`
  if (/non-final/.test(reason)) return 'Too early. The lock time of this transaction is a height the chain has not reached, so no block may contain it yet.'
  if (/script-verify/.test(reason) && way.why) return way.why
  if (/missing|conflict|insufficient fee/.test(reason)) return 'This coin is already spent, or a waiting transaction is spending it. Make a new coin to try again.'
  return explain(reason)
}
export const coinText = (c: Coin) => `${btc(c.sats)} BTC, output ${c.vout} of transaction ${c.txid.slice(0, 16)}…`
