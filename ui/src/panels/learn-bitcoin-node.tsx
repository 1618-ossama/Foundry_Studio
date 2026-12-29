// What the chain lessons share: the gate, and doing things on the private chain without touching what
// somebody else has waiting. Blocks here contain only the transactions of the experiment.
import { useEffect, type ReactNode } from 'react'
import { Button, ErrorBox, Note } from '../components/ui'
import { openPanel } from '../store'
import { amount, sats, type RawTx } from './bitcoin-model'
import { ask, refresh, start, useBitcoin } from './bitcoin-state'
import { useRun } from './learn-common'
import './learn-bitcoin.css'

/** Shows the experiment only while the chain runs. */
export function Chain({ children }: { children: ReactNode }) {
  const { status, busy, error } = useBitcoin()
  useEffect(() => { void refresh() }, [])
  if (status?.running) return <>{children}</>
  const wrong = error && <ErrorBox error={error.message} detail={error.detail} />
  if (!status) return wrong || <p className="muted">Looking for Bitcoin Core…</p>
  return (
    <div className="stack">
      {status.path ? (
        <>
          <Note>This experiment runs on your private Bitcoin chain, which is not running.</Note>
          <div className="row">
            <Button kind="primary" icon="play" disabled={!!busy} onClick={() => start()}>Start the chain</Button>
            {busy && <span className="muted" role="status"><span className="spinner" /> {busy}…</span>}
          </div>
        </>
      ) : (
        <>
          <Note tone="warning">This experiment needs Bitcoin Core, which was not found.</Note>
          <div><Button kind="primary" onClick={() => openPanel('bitcoin', 'bitcoin')}>Go to the Bitcoin workspace</Button></div>
        </>
      )}
      {wrong}
    </div>
  )
}

/** Like useRun, and the Bitcoin workspace reads the chain again afterwards. */
export function useChainRun() {
  const { busy, run, box } = useRun()
  return { busy, box, run: (f: () => Promise<void>) => run(async () => { try { await f() } finally { void refresh() } }) }
}

export const newAddress = (wallet: string) => ask<string>('getnewaddress', [], wallet)
export const scriptOf = async (address: string) => (await ask<{ scriptPubKey: string }>('validateaddress', [address])).scriptPubKey
export interface Coin { txid: string; vout: number; sats: number; address: string; confirmations: number }
export const coins = async (wallet: string): Promise<Coin[]> =>
  (await ask<(Omit<Coin, 'sats'> & { amount: number })[]>('listunspent', [0], wallet)).map((c) => ({ ...c, sats: sats(c.amount) })).sort((a, b) => b.sats - a.sats)

/** A block with exactly these waiting transactions, whatever else is waiting. */
export const mineOnly = async (txids: string[]) => (await ask<{ hash: string }>('generateblock', [await newAddress('Miner'), txids])).hash
export const emptyBlocks = async (n: number) => { for (let i = 0; i < n; i++) await mineOnly([]) }

export type Pay = [address: string, sats: number]
export interface Signed { hex: string; txid: string; vsize: number; decoded: RawTx }
export async function make(wallet: string, from: { txid: string; vout: number }[], to: Pay[], locktime = 0): Promise<Signed> {
  const unsigned = await ask<string>('createrawtransaction', [from.map((c) => ({ txid: c.txid, vout: c.vout, sequence: 0xfffffffd })), to.map(([a, n]) => ({ [a]: amount(n) })), locktime])
  return signed(wallet, unsigned)
}
export async function signed(wallet: string, unsigned: string): Promise<Signed> {
  const r = await ask<{ hex: string; complete: boolean; errors?: { error: string }[] }>('signrawtransactionwithwallet', [unsigned], wallet)
  if (!r.complete) throw new Error(`${wallet} cannot sign it all: ${r.errors?.[0]?.error ?? 'a key is missing'}. Run the experiment again.`)
  const decoded = await ask<RawTx>('decoderawtransaction', [r.hex])
  return { hex: r.hex, txid: decoded.txid, vsize: decoded.vsize, decoded }
}
/** Pays with one coin at a price per vbyte; what is left after `to` goes back to `change`. */
export async function payAtRate(wallet: string, coin: Coin, to: Pay[], change: string, perByte: number, locktime = 0) {
  const paid = to.reduce((n, [, s]) => n + s, 0)
  const build = (fee: number) => make(wallet, [coin], [...to, [change, coin.sats - paid - fee]], locktime)
  // A first signature only to learn the size. It can be a byte or so off, never enough to change the order.
  const { vsize } = await build(1000)
  const fee = Math.ceil(vsize * perByte)
  return { ...(await build(fee)), fee }
}
export const send = (hex: string) => ask<string>('sendrawtransaction', [hex])
export const test = async (hex: string, maxRate?: number) =>
  (await ask<{ allowed?: boolean; 'reject-reason'?: string; fees?: { base: number } }[]>('testmempoolaccept', maxRate === undefined ? [[hex]] : [[hex], maxRate]))[0]

/** New coins of these sizes, in a block, out of one coin of the miner. */
export async function fund(to: Pay[]): Promise<Coin[]> {
  const total = to.reduce((n, [, s]) => n + s, 0), fee = 2000
  let coin = (await coins('Miner')).find((c) => c.confirmations > 0 && c.sats > total + fee)
  for (let i = 0; !coin && i < 101; i++) {
    await emptyBlocks(1)
    coin = (await coins('Miner')).find((c) => c.confirmations > 0 && c.sats > total + fee)
  }
  if (!coin) throw new Error('The miner has no coin large enough. Start a new chain in the Bitcoin workspace.')
  const tx = await make('Miner', [coin], [...to, [await newAddress('Miner'), coin.sats - total - fee]])
  await send(tx.hex)
  await mineOnly([tx.txid])
  return to.map(([address, s], vout) => ({ txid: tx.txid, vout, sats: s, address, confirmations: 1 }))
}
/** One new coin for somebody. */
export const give = async (who: string, s: number) => (await fund([[await newAddress(who), s]]))[0]
