// The transaction being built by hand. It outlives its panel.
import { create } from 'zustand'
import { errText } from '../lib/format'
import { openPanel } from '../store'
import { amount, btc, feeOf, key, parseBtc, sats, type Coin, type RawTx, type Tx } from './bitcoin-model'
import { act, ask, useBitcoin } from './bitcoin-state'

export interface Output { to: string; amount: string }
export interface Verdict { ok: boolean; reason?: string }
interface Build {
  from: string
  picked: string[]
  outputs: Output[]
  locktime: string
  /** Replaces this waiting transaction, if it is accepted. */
  replaces?: string
  unsigned?: string
  decoded?: RawTx
  signed?: string
  verdict?: Verdict
  sent?: string
  error: { message: string; detail?: string } | null
}
const START: Build = { from: 'Alice', picked: [], outputs: [{ to: 'Bob', amount: '1' }], locktime: '', error: null }
export const useBuild = create<Build>(() => START)
const put = useBuild.setState
const now = useBuild.getState

/** A change to what goes in makes everything after it out of date. */
const LATER = { unsigned: undefined, decoded: undefined, signed: undefined, verdict: undefined, sent: undefined, error: null }
export const edit = (p: Partial<Build>) => put({ ...p, ...LATER })
export const begin = (from: string) => put({ ...START, ...LATER, replaces: undefined, from })

export const coinsOf = (from: string): Coin[] => useBitcoin.getState().people.find((p) => p.name === from)?.coins ?? []
export function sums(b: Build): { in: number; out: number; fee: number } {
  const taken = coinsOf(b.from).filter((c) => b.picked.includes(key(c))).reduce((n, c) => n + c.sats, 0)
  const out = b.outputs.reduce((n, o) => { try { return n + parseBtc(o.amount) } catch { return n } }, 0)
  return { in: taken, out, fee: taken - out }
}

const step = async (f: () => Promise<Partial<Build>>) => {
  put({ error: null })
  try {
    put(await f())
  } catch (e) {
    put({ error: { message: errText(e), detail: (e as { detail?: string }).detail } })
  }
}
/** A person stands for a new address of theirs. */
const addressOf = (to: string) => (useBitcoin.getState().people.some((p) => p.name === to) ? ask<string>('getnewaddress', [], to) : Promise.resolve(to.trim()))

export const make = () => step(async () => {
  const b = now()
  if (!b.picked.length) throw new Error('Choose at least one coin to spend.')
  if (!b.outputs.length) throw new Error('Add at least one output.')
  const locktime = b.locktime.trim() ? Number(b.locktime) : 0
  if (!Number.isInteger(locktime) || locktime < 0 || locktime > 0xffffffff) throw new Error('The lock time is a block number or a time in seconds.')
  const inputs = b.picked.map((k) => { const [txid, vout] = k.split(':'); return { txid, vout: Number(vout), sequence: 0xfffffffd } })
  const outputs = []
  for (const o of b.outputs) outputs.push({ [await addressOf(o.to)]: amount(parseBtc(o.amount)) })
  const unsigned = await ask<string>('createrawtransaction', [inputs, outputs, locktime])
  return { ...LATER, unsigned, decoded: await ask<RawTx>('decoderawtransaction', [unsigned]) }
})
export const sign = () => step(async () => {
  const r = await ask<{ hex: string; complete: boolean; errors?: { error: string }[] }>('signrawtransactionwithwallet', [now().unsigned], now().from)
  if (!r.complete) throw new Error(`${now().from} cannot sign it all: ${r.errors?.[0]?.error ?? 'a key is missing'}`)
  return { signed: r.hex, decoded: await ask<RawTx>('decoderawtransaction', [r.hex]), verdict: undefined, sent: undefined }
})
export const test = () => step(async () => {
  const [r] = await ask<{ allowed?: boolean; 'reject-reason'?: string }[]>('testmempoolaccept', [[now().signed]])
  return { verdict: { ok: !!r.allowed, reason: r['reject-reason'] } }
})
export async function send() {
  const ok = await act('Sending', async () => put({ sent: await ask<string>('sendrawtransaction', [now().signed]), error: null }))
  if (!ok) put({ error: useBitcoin.getState().error })
}

/** The same transaction with a higher fee, taken from its last output. */
export function replace(t: Tx) {
  const { owners } = useBitcoin.getState(), from = owners[t.vin[0].prevout?.scriptPubKey.address ?? ''] || 'Alice'
  const more = Math.max(1000, feeOf(t))
  const outputs = t.vout.map((o) => ({ to: o.scriptPubKey.address ?? '', amount: btc(sats(o.value)) }))
  const last = outputs.at(-1)!
  last.amount = btc(Math.max(0, parseBtc(last.amount) - more))
  put({ ...START, ...LATER, from, picked: t.vin.map(key), outputs, locktime: t.locktime ? String(t.locktime) : '', replaces: t.txid })
  openPanel('btc-build')
}
