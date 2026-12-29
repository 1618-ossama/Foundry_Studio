// Lessons on coins, fees and double spends, run on the private chain.
import { useState, type ReactNode } from 'react'
import { Badge, Button, Field, Input, KV, Note, Stat, Stats } from '../components/ui'
import { int } from '../lib/format'
import { btc, explain, parseBtc, sats } from './bitcoin-model'
import { ask } from './bitcoin-state'
import { Chain, coins, emptyBlocks, fund, give, make, mineOnly, newAddress, payAtRate, send, test, useChainRun, type Coin, type Signed } from './learn-bitcoin-node'
import type { LabView } from './learn-labs'

const short = (id: string) => `${id.slice(0, 10)}…`
const sat = (n: number) => `${int(n)} sat`
const fail = (m: string): never => { throw new Error(m) }

export function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <table className="table btcl-table">
      <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
    </table>
  )
}
export const Run = ({ busy, onClick, children }: { busy: boolean; onClick: () => unknown; children: ReactNode }) => (
  <div><Button kind="primary" icon="play" disabled={busy} onClick={onClick}>{busy ? 'Working…' : children}</Button></div>
)
/** What a transaction takes in and puts out. */
function Flow({ inputs, outputs }: { inputs: ReactNode[]; outputs: ReactNode[] }) {
  return (
    <div className="btcl-tx">
      <div><h4>Uses up</h4>{inputs.map((x, i) => <div key={i}>{x}</div>)}</div>
      <div><h4>Makes</h4>{outputs.map((x, i) => <div key={i}>{x}</div>)}</div>
    </div>
  )
}

const CoinsView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ before: number; coins: Coin[]; added: string }>()
  const { busy, run, box } = useChainRun()
  const go = () => run(async () => {
    setOut(undefined)
    const before = (await coins('Alice')).length
    const made = await fund([[await newAddress('Alice'), 30_000_000], [await newAddress('Alice'), 20_000_000]])
    const after = await coins('Alice')
    setOut({ before, coins: after, added: made[0].txid })
    onResult({ added: String(after.length - before) })
  })
  return (
    <div className="stack">
      <Run busy={busy} onClick={go}>Pay Alice 0.3 and 0.2 BTC</Run>
      {box}
      {out && (
        <>
          <Stats><Stat label="Coins before" value={out.before} /><Stat label="Coins now" value={out.coins.length} /><Stat label="Alice's balance" value={`${btc(out.coins.reduce((n, c) => n + c.sats, 0))} BTC`} sub="the sum of the list" /></Stats>
          <div className="btcl-scroll"><Table head={['Coin (transaction : output)', 'BTC', '']} rows={out.coins.map((c) => [<span className="mono">{short(c.txid)}:{c.vout}</span>, btc(c.sats), c.txid === out.added && <Badge tone="good">New</Badge>])} /></div>
        </>
      )}
    </div>
  )
}

const PaymentView: LabView = ({ onResult }) => {
  const [value, setValue] = useState('0.2'), [fee, setFee] = useState('1000')
  const [out, setOut] = useState<{ coin: Coin; paid: number; change: number; fee: number; txid: string }>()
  const { busy, run, box } = useChainRun()
  const go = () => run(async () => {
    setOut(undefined)
    const paid = parseBtc(value), f = Number(fee)
    if (!Number.isInteger(f) || f < 200 || f > 100_000) fail('Choose a fee of 200 to 100,000 satoshi.')
    if (paid < 1000 || paid > 49_800_000) fail('Choose a payment from 0.00001 to 0.498 BTC, out of a coin of 0.5.')
    const coin = await give('Alice', 50_000_000)
    const tx = await make('Alice', [coin], [[await newAddress('Bob'), paid], [await newAddress('Alice'), coin.sats - paid - f]])
    await send(tx.hex)
    await mineOnly([tx.txid])
    const change = sats(tx.decoded.vout[1].value)
    setOut({ coin, paid, change, fee: coin.sats - paid - change, txid: tx.txid })
    onResult({ change: String(change) })
  })
  return (
    <div className="stack">
      <div className="row end">
        <div className="learn-narrow"><Field label="Pay Bob (BTC)"><Input mono value={value} onValue={setValue} /></Field></div>
        <div className="learn-narrow"><Field label="Fee (satoshi)"><Input mono value={fee} onValue={setFee} /></Field></div>
      </div>
      <Run busy={busy} onClick={go}>Build, sign and mine the payment</Run>
      {box}
      {out && (
        <>
          <Flow inputs={[<>Alice's coin of <b>{btc(out.coin.sats)} BTC</b></>]} outputs={[<>Bob: <b>{btc(out.paid)} BTC</b></>, <>Alice, the change: <b>{btc(out.change)} BTC</b></>]} />
          <KV rows={[['Fee: in minus out', sat(out.fee)], ['Transaction, now in a block', <code className="learn-wrap">{out.txid}</code>]]} />
        </>
      )}
    </div>
  )
}

const ForgotView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ fee: number; reason?: string; unlimited: boolean; txid: string; kept: boolean }>()
  const { busy, run, box } = useChainRun()
  const go = () => run(async () => {
    setOut(undefined)
    const coin = await give('Alice', 50_000_000)
    const tx = await make('Alice', [coin], [[await newAddress('Bob'), 20_000_000]])
    const checked = await test(tx.hex)
    // The second question leaves out the limit that the sender's own command sets. Nothing is sent.
    const free = await test(tx.hex, 0)
    const fee = sats(free.fees?.base ?? 0)
    const kept = !(await ask<string[]>('getrawmempool')).includes(tx.txid)
    setOut({ fee, reason: checked.allowed ? undefined : checked['reject-reason'], unlimited: !!free.allowed, txid: tx.txid, kept })
    onResult({ fee: String(fee) })
  })
  return (
    <div className="stack">
      <Run busy={busy} onClick={go}>Build it and ask the node (nothing is sent)</Run>
      {box}
      {out && (
        <>
          <Flow inputs={[<>Alice's coin of <b>0.5 BTC</b></>]} outputs={[<>Bob: <b>0.2 BTC</b></>, <span className="muted">no change output</span>]} />
          <Stats><Stat label="Fee the miner would get" value={sat(out.fee)} sub={`${btc(out.fee)} BTC`} /></Stats>
          <KV rows={[
            ['With the usual safety limit', out.reason ? <><Badge tone="warning">Refused</Badge> {explain(out.reason)} <span className="mono">{out.reason}</span></> : <Badge tone="good">Accepted</Badge>],
            ['With the limit switched off', out.unlimited ? <><Badge tone="critical">Would be accepted</Badge> It is a valid transaction.</> : <Badge>Refused</Badge>],
            ['Sent', out.kept ? 'No. It is not waiting anywhere.' : 'Yes'],
          ]} />
        </>
      )}
    </div>
  )
}

// ---- Fees ----

interface Entry { vsize: number; fees: { base: number; ancestor: number }; ancestorsize: number }
const entry = (txid: string) => ask<Entry>('getmempoolentry', [txid])
/**
 * The waiting transactions in the order the node would put them into a block of its own. The node keeps
 * a template for some seconds, unless a new block arrives: so only ask once per block.
 */
const template = async () => (await ask<{ transactions: { txid: string }[] }>('getblocktemplate', [{ rules: ['segwit'] }])).transactions.map((t) => t.txid)

interface Offer { name: string; vsize: number; fee: number; place: number; txid: string }
const MARKET = [{ name: 'A', rate: 10, payments: 1 }, { name: 'B', rate: 6, payments: 11 }, { name: 'C', rate: 15, payments: 1 }]

const MarketView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ offers: Offer[]; block: string }>()
  const { busy, run, box } = useChainRun()
  const go = () => run(async () => {
    setOut(undefined)
    const address = await newAddress('Alice')
    const made = await fund([[address, 1_000_000], [await newAddress('Alice'), 1_000_000], [await newAddress('Alice'), 1_000_000]])
    const sent: { txid: string; name: string }[] = []
    for (const [i, m] of MARKET.entries()) {
      const to: [string, number][] = []
      for (let k = 0; k < m.payments; k++) to.push([await newAddress('Bob'), 20_000])
      const tx = await payAtRate('Alice', made[i], to, await newAddress('Alice'), m.rate)
      await send(tx.hex)
      sent.push({ txid: tx.txid, name: m.name })
    }
    const order = await template()
    const offers: Offer[] = []
    for (const s of sent) {
      const e = await entry(s.txid)
      offers.push({ ...s, vsize: e.vsize, fee: sats(e.fees.base), place: order.indexOf(s.txid) + 1 })
    }
    const winner = [...offers].sort((a, b) => a.place - b.place)[0]
    // A block with room for one of the three.
    const block = await mineOnly([winner.txid])
    setOut({ offers, block })
    onResult({ winner: winner.name })
  })
  return (
    <div className="stack">
      <Table head={['Payment', 'Offers per vbyte', 'Pays Bob']} rows={MARKET.map((m) => [m.name, `${m.rate} sat`, `${m.payments} ${m.payments === 1 ? 'output' : 'outputs'}`])} />
      <Run busy={busy} onClick={go}>Send all three, then mine room for one</Run>
      {box}
      {out && (
        <>
          <Table head={['Payment', 'Size', 'Fee', 'Per vbyte', 'Place in the template']}
            rows={out.offers.map((o) => [<>{o.name} {o.place === Math.min(...out.offers.map((x) => x.place)) && <Badge tone="good">In the block</Badge>}</>, `${o.vsize} vB`, sat(o.fee), (o.fee / o.vsize).toFixed(1), o.place])} />
          <p className="muted">The other two are still waiting. Mine a block in the Bitcoin workspace to take them.</p>
        </>
      )}
    </div>
  )
}

const ReplaceView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ first: Signed & { fee: number }; same: string; second: Signed & { fee: number }; minimum: number; gone: boolean }>()
  const { busy, run, box } = useChainRun()
  const go = () => run(async () => {
    setOut(undefined)
    const coin = await give('Alice', 1_000_000), bob = await newAddress('Bob'), change = await newAddress('Alice')
    const height = await ask<number>('getblockcount')
    const first = await payAtRate('Alice', coin, [[bob, 500_000]], change, 2)
    await send(first.hex)
    // The same payment and fee. Another lock time, already reached, makes it a different transaction.
    const again = await make('Alice', [coin], [[bob, 500_000], [change, coin.sats - 500_000 - first.fee]], height)
    const refused = await test(again.hex)
    const step = sats((await ask<{ incrementalrelayfee: number }>('getmempoolinfo')).incrementalrelayfee)
    const second = await payAtRate('Alice', coin, [[bob, 500_000]], change, 10)
    await send(second.hex)
    const gone = !(await ask<string[]>('getrawmempool')).includes(first.txid)
    setOut({ first, same: refused.allowed ? '' : refused['reject-reason'] ?? 'refused', second, minimum: first.fee + Math.ceil((step * second.vsize) / 1000), gone })
    onResult({ equal: refused.allowed ? 'yes' : 'no' })
  })
  return (
    <div className="stack">
      <Run busy={busy} onClick={go}>Send a payment, then try to change it</Run>
      {box}
      {out && (
        <>
          <Table head={['Version', 'Fee', 'What the node said']} rows={[
            ['First, 2 sat per vbyte', sat(out.first.fee), out.gone ? <Badge tone="warning">Dropped: replaced</Badge> : <Badge tone="good">Waiting</Badge>],
            ['Other bytes, same fee', sat(out.first.fee), out.same ? <><Badge tone="critical">Refused</Badge> <span className="mono learn-wrap">{out.same}</span></> : <Badge tone="good">Accepted</Badge>],
            ['10 sat per vbyte', sat(out.second.fee), <Badge tone="good">Waiting</Badge>],
          ]} />
          <p className="muted">For this size, a replacement had to pay at least {sat(out.minimum)}: the old fee and a little for its own size. The new version is still waiting.</p>
        </>
      )}
    </div>
  )
}

const CpfpView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ rows: { name: string; fee: number; vsize: number; before: number; after: number }[]; together: number }>()
  const { busy, run, box } = useChainRun()
  const go = () => run(async () => {
    setOut(undefined)
    const made = await fund([[await newAddress('Alice'), 1_000_000], [await newAddress('Alice'), 1_000_000]])
    const parent = await payAtRate('Alice', made[0], [[await newAddress('Bob'), 500_000]], await newAddress('Alice'), 1)
    await send(parent.hex)
    const rival = await payAtRate('Alice', made[1], [[await newAddress('Bob'), 100_000]], await newAddress('Alice'), 5)
    await send(rival.hex)
    const before = await template()
    // Bob spends the coin that is not in a block yet, to an address of his own.
    const unsigned = async (fee: number) => make('Bob', [{ txid: parent.txid, vout: 0 }], [[await newAddress('Bob'), 500_000 - fee]])
    const child = await unsigned(Math.ceil((await unsigned(1000)).vsize * 30))
    await send(child.hex)
    // An empty block, so that the node builds a new template at once.
    await emptyBlocks(1)
    const after = await template()
    const rows = []
    for (const [name, t] of [['Parent: Alice pays Bob', parent], ['Rival: another payment', rival], ['Child: Bob spends it', child]] as const) {
      const e = await entry(t.txid)
      rows.push({ name, fee: sats(e.fees.base), vsize: e.vsize, before: before.indexOf(t.txid) + 1, after: after.indexOf(t.txid) + 1 })
    }
    const c = await entry(child.txid)
    setOut({ rows, together: sats(c.fees.ancestor) / c.ancestorsize })
    onResult({ first: rows[0].after < rows[1].after ? 'parent' : 'rival' })
    // A block with room for the parent and its child.
    await mineOnly([parent.txid, child.txid])
  })
  return (
    <div className="stack">
      <Run busy={busy} onClick={go}>Send parent and rival, then the child</Run>
      {box}
      {out && (
        <>
          <Table head={['Transaction', 'Fee', 'Per vbyte', 'Place without child', 'Place with child']}
            rows={out.rows.map((r) => [r.name, sat(r.fee), (r.fee / r.vsize).toFixed(1), r.before || 'not there', r.after])} />
          <Stats><Stat label="Parent and child together" value={`${out.together.toFixed(1)} sat per vbyte`} sub="what a miner gets for both" /></Stats>
          <p className="muted">Parent and child were then mined. The rival is still waiting.</p>
        </>
      )}
    </div>
  )
}

// ---- Double spends ----

const DoubleView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ a: Signed & { fee: number }; b: Signed & { fee: number }; waiting: string[] }>()
  const { busy, run, box } = useChainRun()
  const go = () => run(async () => {
    setOut(undefined)
    const coin = await give('Alice', 1_000_000), change = await newAddress('Alice')
    const a = await payAtRate('Alice', coin, [[await newAddress('Bob'), 900_000]], change, 2)
    await send(a.hex)
    const b = await payAtRate('Alice', coin, [[await newAddress('Alice'), 900_000]], change, 20)
    await send(b.hex)
    const waiting = await ask<string[]>('getrawmempool')
    setOut({ a, b, waiting })
    onResult({ waiting: waiting.includes(b.txid) ? 'second' : 'first' })
    await mineOnly([waiting.includes(b.txid) ? b.txid : a.txid])
  })
  return (
    <div className="stack">
      <Run busy={busy} onClick={go}>Send the coin to Bob, then to Alice</Run>
      {box}
      {out && (
        <>
          <Table head={['Transaction', 'Pays 0.009 BTC to', 'Fee', 'After both were sent']} rows={([['First', 'Bob', out.a], ['Second', 'Alice herself', out.b]] as const).map(([name, to, t]) => [
            <>{name} <span className="mono muted">{short(t.txid)}</span></>, to, sat(t.fee), out.waiting.includes(t.txid) ? <Badge tone="good">Waiting</Badge> : <Badge tone="critical">Gone</Badge>,
          ])} />
          <p className="muted">The one that was waiting was then mined. Bob's payment can no longer happen.</p>
        </>
      )}
    </div>
  )
}

interface Paid { txid: string; block: string; height: number; other: string; after?: { confirmations: number; inChain: boolean; blocks: string[] } }
const ReorgView: LabView = ({ onResult }) => {
  const [paid, setPaid] = useState<Paid>()
  const { busy, run, box } = useChainRun()
  const confirmations = async (txid: string) => (await ask<{ confirmations: number }>('gettransaction', [txid], 'Bob')).confirmations
  const pay = () => run(async () => {
    setPaid(undefined)
    const coin = await give('Alice', 1_000_000), change = await newAddress('Alice')
    // Both are signed now, while the coin is unspent.
    const a = await payAtRate('Alice', coin, [[await newAddress('Bob'), 900_000]], change, 2)
    const b = await payAtRate('Alice', coin, [[await newAddress('Alice'), 900_000]], change, 2)
    await send(a.hex)
    const block = await mineOnly([a.txid])
    setPaid({ txid: a.txid, block, height: await ask<number>('getblockcount'), other: b.hex })
  })
  const rewrite = () => run(async () => {
    const p = paid!
    if ((await ask<string>('getbestblockhash')) !== p.block) fail('The newest block is no longer the one with the payment. Press the first button again.')
    await ask('invalidateblock', [p.block])
    const blocks: string[] = []
    try {
      // A raw transaction goes into the block although the node has another one waiting for that coin.
      blocks.push(await mineOnly([p.other]), await mineOnly([]))
    } catch (e) {
      await ask('reconsiderblock', [p.block])
      throw e
    }
    const n = await confirmations(p.txid)
    setPaid({ ...p, after: { confirmations: n, inChain: n > 0, blocks } })
    onResult({ still: n > 0 ? 'yes' : 'no' })
  })
  return (
    <div className="stack">
      <Run busy={busy} onClick={pay}>Pay Bob and put it in a block</Run>
      {paid && <KV rows={[['Payment', <code className="learn-wrap">{paid.txid}</code>], [`Block ${paid.height}`, <code className="learn-wrap">{paid.block}</code>], ['Bob sees', '1 confirmation']]} />}
      {paid && !paid.after && <div><Button kind="primary" icon="refresh" disabled={busy} onClick={rewrite}>Replace that block with two others</Button></div>}
      {box}
      {paid?.after && (
        <>
          <KV rows={[[`Block ${paid.height} now`, <code className="learn-wrap">{paid.after.blocks[0]}</code>], [`Block ${paid.height + 1}`, <code className="learn-wrap">{paid.after.blocks[1]}</code>]]} />
          <Stats><Stat label="Bob's payment: confirmations" value={paid.after.confirmations} sub={paid.after.confirmations < 0 ? 'below zero: a transaction in the chain contradicts it' : ''} /></Stats>
          <Note tone="warning">The coin now belongs to Alice again, in block {paid.height}. Your node was told to reject the old block. In a public network the same happens when a branch with more work arrives.</Note>
        </>
      )}
    </div>
  )
}

const onChain = (View: LabView): LabView => function ChainView(p) { return <Chain><View {...p} /></Chain> }

export const COIN_VIEWS: Record<string, LabView> = {
  coins: onChain(CoinsView), payment: onChain(PaymentView), forgot: onChain(ForgotView),
  market: onChain(MarketView), replace: onChain(ReplaceView), cpfp: onChain(CpfpView),
  double: onChain(DoubleView), reorg: onChain(ReorgView),
}
