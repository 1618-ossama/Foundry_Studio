// Transactions of the private Bitcoin chain, as Bitcoin Core describes them. Amounts are whole satoshis.

export interface Coin { txid: string; vout: number; sats: number; address: string; confirmations: number; /** Waiting transaction that spends it. */ spentBy?: string }
export interface RawOut { value: number; n: number; scriptPubKey: { hex: string; asm: string; type: string; address?: string } }
export interface RawIn { txid?: string; vout?: number; coinbase?: string; sequence: number; txinwitness?: string[]; scriptSig?: { hex: string; asm: string }; prevout?: { generated: boolean; height: number; value: number; scriptPubKey: RawOut['scriptPubKey'] } }
export interface RawTx { txid: string; hex: string; vsize: number; weight: number; version: number; locktime: number; vin: RawIn[]; vout: RawOut[]; fee?: number }
/** A transaction with where it is: in a block, or waiting. */
export interface Tx extends RawTx { height: number | null }
export interface Block { hash: string; height: number; time: number; nTx: number; tx: RawTx[]; bits: string; nonce: number; difficulty: number }

export const sats = (btc: number | string) => Math.round(Number(btc) * 1e8)
export const btc = (n: number) => {
  const s = (Math.abs(n) / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
  return `${n < 0 ? '−' : ''}${s}`
}
/** What Bitcoin Core takes for an amount. */
export const amount = (n: number) => (n / 1e8).toFixed(8)
/** Reads an amount in bitcoin, exactly. */
export function parseBtc(text: string): number {
  const m = /^(\d+)(?:[.,](\d{1,8}))?$/.exec(text.trim())
  if (!m) throw new Error(`“${text}” is not an amount: use up to 8 decimals, such as 0.5`)
  return Number(m[1]) * 1e8 + Number((m[2] ?? '').padEnd(8, '0'))
}

export const key = (c: { txid?: string; vout?: number }) => `${c.txid}:${c.vout}`
export const inputsOf = (t: RawTx) => t.vin.reduce((n, i) => n + sats(i.prevout?.value ?? 0), 0)
export const outputsOf = (t: RawTx) => t.vout.reduce((n, o) => n + sats(o.value), 0)
export const feeOf = (t: RawTx) => (t.vin[0]?.coinbase !== undefined ? 0 : inputsOf(t) - outputsOf(t))
export const rate = (fee: number, vsize: number) => (vsize ? fee / vsize : 0)
/** Whether it says that it may be replaced (BIP-125). Current nodes accept a better one either way. */
export const signalsReplacement = (t: RawTx) => t.vin.some((i) => i.sequence < 0xfffffffe)

export interface Flow {
  nodes: { id: string; kind: 'tx' | 'coin'; title: string; lines: string[]; waiting?: boolean; owner?: string }[]
  edges: { from: string; to: string; label: string }[]
}
/**
 * Transactions as a graph: what one puts out, another takes in. Coins that nobody has spent stand at the
 * end. Rewards that were never touched are left out, as they would hide the rest.
 */
export function flow(txs: Tx[], owner: (address?: string) => string | undefined, limit = 14): Flow {
  const spent = new Set(txs.flatMap((t) => t.vin.map(key)))
  const chosen = txs.filter((t) => t.vin[0]?.coinbase === undefined || t.vout.some((o) => spent.has(`${t.txid}:${o.n}`))).slice(-limit)
  const ids = new Set(chosen.map((t) => t.txid)), nodes: Flow['nodes'] = [], edges: Flow['edges'] = []
  for (const t of chosen) {
    const reward = t.vin[0]?.coinbase !== undefined
    nodes.push({ id: t.txid, kind: 'tx', waiting: t.height === null, title: `${reward ? 'Reward' : 'Transaction'} ${t.txid.slice(0, 8)}`, lines: [t.height === null ? 'waiting' : `block ${t.height}`, reward ? 'new coins' : `fee ${feeOf(t).toLocaleString('en')} sat`] })
    for (const i of t.vin) if (i.txid && ids.has(i.txid)) edges.push({ from: i.txid, to: t.txid, label: btc(sats(i.prevout?.value ?? 0)) })
    for (const o of t.vout) {
      const id = `${t.txid}:${o.n}`
      if (spent.has(id) || !sats(o.value)) continue
      const who = owner(o.scriptPubKey.address)
      nodes.push({ id, kind: 'coin', title: `${btc(sats(o.value))} BTC`, lines: [who ?? o.scriptPubKey.type], owner: who, waiting: t.height === null })
      edges.push({ from: t.txid, to: id, label: '' })
    }
  }
  return { nodes, edges }
}

/** Bitcoin Core's short reasons for refusing a transaction, in words. */
export function explain(reason: string): string {
  const known: [RegExp, string][] = [
    [/txn-mempool-conflict/, 'It spends a coin that a waiting transaction spends as well, and may not replace that one.'],
    [/insufficient fee/, 'It spends a coin that a waiting transaction spends as well. To replace that one, it has to pay a higher fee, in total and per byte.'],
    [/missing-?or-?spent|missingorspent/i, 'A coin it spends does not exist, or has already been spent in a block.'],
    [/bad-txns-in-belowout/, 'It puts out more than it takes in. Only the reward of a block may create coins.'],
    [/min relay fee not met|mempool min fee/, 'Its fee is too low for nodes to pass it on.'],
    [/max-?fee-?exceeded|max fee exceeded/i, 'The fee is so high that it looks like a mistake. Is an output for the change missing?'],
    [/premature-spend-of-coinbase/, 'It spends the reward of a block that does not have 100 blocks after it yet.'],
    [/non-final/, 'Its lock time has not been reached.'],
    [/non-BIP68-final/, 'A coin it spends is not old enough for its relative lock.'],
    [/dust/, 'An output is so small that spending it would cost more than it is worth.'],
    [/script-verify-flag|mandatory-script/, 'A script does not accept its signature or data.'],
    [/already in (utxo set|block chain)|txn-already-known|txn-already-in-mempool/, 'The node knows this transaction already.'],
  ]
  return known.find(([r]) => r.test(reason))?.[1] ?? 'Bitcoin Core refuses it.'
}
