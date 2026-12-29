// The small optimistic rollup of Rollup.sol: a sequencer, four users with keys of their own, and
// anybody who recomputes what was posted.
import { useState, type ReactNode } from 'react'
import { decodeFunctionData, type Abi, type Hex } from 'viem'
import { Badge, Button, KV, Note } from '../components/ui'
import { read, rpc } from '../lib/chain'
import { eth, short } from '../lib/format'
import { proofOf, replay, rootOf, witness, type Leaf, type Move } from './learn-accounts-model'
import { balance, call, ClockNote, dayAhead, fresh, Go, Log, must, node, put, type Sent } from './learn-accounts-run'
import { useRun } from './learn-common'
import type { LabView } from './learn-labs'

const E = 10n ** 18n
const NAMES = ['Alice', 'Bob', 'Carol', 'Mallory']
const DEPOSITS = [5n, 3n, 2n, 0n]
const TXS: Move[] = [{ from: 0, to: 1, amount: 2n * E }, { from: 1, to: 2, amount: E }, { from: 2, to: 2, amount: E }]
const say = (t: Move) => (t.to === t.from ? `${NAMES[t.from]} moves ${eth(t.amount)} out` : `${NAMES[t.from]} pays ${NAMES[t.to]} ${eth(t.amount)}`)

type Rollup = Awaited<ReturnType<typeof open>>
async function open() {
  const users = NAMES.map(fresh)
  const rollup = await put('SmallRollup', [], E)
  for (let i = 0; i < 4; i++) await must(call(`${NAMES[i]} joins`, rollup, 'join', [users[i].address], node(0), DEPOSITS[i] * E))
  const genesis: Leaf[] = users.map((u, i) => ({ owner: u.address, balance: DEPOSITS[i] * E, exited: 0n, nonce: 0n }))
  if ((await read<Hex>(rollup, 'genesisRoot')) !== rootOf(genesis)) throw new Error('The contract computed another first state than this page.')
  return { rollup, users, genesis }
}

/**
 * The users sign, the sequencer computes a root after each transaction and posts both. A false
 * sequencer gives Mallory all deposits from the second transaction on, which no transaction says.
 */
async function post(r: Rollup, honest: boolean) {
  const states = replay(r.genesis, TXS)
  if (!honest) for (const s of states.slice(1)) s[3].exited += 10n * E
  const txs = []
  for (const [i, t] of TXS.entries()) {
    const nonce = (i ? states[i - 1] : r.genesis)[t.from].nonce
    const hash = await read<Hex>(r.rollup, 'txHash', [t.from, t.to, t.amount, nonce])
    txs.push({ ...t, signature: await r.users[t.from].sign({ hash }) })
  }
  const roots = states.map(rootOf)
  const sent = await must(call(`Sequencer posts ${TXS.length} transactions and roots`, r.rollup, 'postBatch', [txs, roots]))
  return { txs, roots, states, sent }
}
type Posted = Awaited<ReturnType<typeof post>>

/** Reads the batch back from the chain, as anybody can, and computes the roots again. */
async function recompute(r: Rollup, sent: Sent) {
  const tx = await rpc<{ input: Hex }>('eth_getTransactionByHash', sent.receipt.transactionHash)
  const [txs, posted] = decodeFunctionData({ abi: r.rollup.contract.abi as Abi, data: tx.input }).args as [Move[], Hex[]]
  const mine = replay(r.genesis, txs).map(rootOf)
  return { posted, mine, wrong: mine.findIndex((h, i) => h !== posted[i]) }
}
type Check = Awaited<ReturnType<typeof recompute>>

const Accounts = ({ title, leaves }: { title: string; leaves: Leaf[] }) => (
  <table className="table" aria-label={title}>
    <thead><tr><th>{title}</th><th>Balance</th><th>Moved out</th><th>Nonce</th></tr></thead>
    <tbody>{leaves.map((l, i) => <tr key={i}><td>{NAMES[i]}</td><td>{eth(l.balance)}</td><td>{eth(l.exited)}</td><td className="mono">{String(l.nonce)}</td></tr>)}</tbody>
  </table>
)
const Batch = ({ batch, check }: { batch: Posted; check?: Check }) => (
  <table className="table" aria-label="Posted batch">
    <thead><tr><th>#</th><th>Transaction</th><th>Posted root</th>{check && <th>Your root</th>}</tr></thead>
    <tbody>
      {TXS.map((t, i) => (
        <tr key={i}>
          <td>{i + 1}</td><td>{say(t)}</td><td className="mono" title={batch.roots[i]}>{short(batch.roots[i])}</td>
          {check && <td><span className="mono" title={check.mine[i]}>{short(check.mine[i])}</span> <Badge tone={check.mine[i] === check.posted[i] ? 'good' : 'critical'}>{check.mine[i] === check.posted[i] ? 'Same' : 'Differs'}</Badge></td>}
        </tr>
      ))}
    </tbody>
  </table>
)
const Reduced = ({ children }: { children?: ReactNode }) => <Note>A reduced rollup: four accounts, deposits only before the first batch, one sequencer, and a window of one day. {children}</Note>
const rootsNow = async (r: Rollup) => ({ batches: Number(await read<bigint>(r.rollup, 'batchCount')), holds: await balance(r.rollup.address), bond: await read<bigint>(r.rollup, 'bond') })
type Now = Awaited<ReturnType<typeof rootsNow>>
const State = ({ now }: { now: Now }) => <KV rows={[['Batches on the chain', String(now.batches)], ['The contract holds', eth(now.holds)], ["Of which the sequencer's bond", eth(now.bond)]]} />

const BatchView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ r: Rollup; batch?: Posted; check?: Check }>()
  const { busy, run, box } = useRun()
  const start = () => run(async () => setOut({ r: await open() }))
  const send = () => run(async () => {
    const batch = await post(out!.r, true)
    setOut((o) => o && { ...o, batch })
  })
  const again = () => run(async () => {
    const check = await recompute(out!.r, out!.batch!.sent)
    setOut((o) => o && { ...o, check })
    onResult({ bob: String(out!.batch!.states.at(-1)![1].balance / E) })
  })
  return (
    <div className="stack">
      <Reduced />
      <Go busy={busy} onClick={start}>Open a rollup with four deposits</Go>
      {out && !out.batch && <div><Button kind="primary" disabled={busy} onClick={send}>Post an honest batch</Button></div>}
      {box}
      {out && <Accounts title="Before" leaves={out.r.genesis} />}
      {out?.batch && (
        <>
          <Batch batch={out.batch} check={out.check} />
          <Log rows={[out.batch.sent]} />
          <div><Button kind={out.check ? undefined : 'primary'} disabled={busy} onClick={again}>Recompute it yourself</Button></div>
          {out.check && (
            <>
              <Note tone={out.check.wrong < 0 ? undefined : 'warning'}>{out.check.wrong < 0 ? 'Every posted root follows from the transactions. The contract did not check this; you did, from the data on the chain.' : `Transaction ${out.check.wrong + 1} does not lead to the posted root.`}</Note>
              <Accounts title="After" leaves={out.batch.states.at(-1)!} />
            </>
          )}
        </>
      )}
    </div>
  )
}

const WithdrawView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ r: Rollup; batch: Posted; rows: Sent[]; got: bigint; now: Now; ahead: boolean }>()
  const { busy, run, box } = useRun()
  const withdraw = (r: Rollup, batch: Posted, what: string) => {
    const state = batch.states.at(-1)!
    return call(what, r.rollup, 'withdraw', [2, state[2], proofOf(state, 2)])
  }
  const go = () => run(async () => {
    const r = await open(), batch = await post(r, true)
    const early = await withdraw(r, batch, 'Withdraw for Carol at once')
    setOut({ r, batch, rows: [batch.sent, early], got: await balance(r.users[2].address), now: await rootsNow(r), ahead: false })
    onResult({ early: early.ok ? 'yes' : 'no' })
  })
  const then = (later: boolean) => run(async () => {
    const { r, batch } = out!
    if (later) await dayAhead()
    const sent = later ? undefined : await withdraw(r, batch, 'Withdraw for Carol')
    const got = await balance(r.users[2].address), now = await rootsNow(r)
    setOut((o) => o && { ...o, got, now, ahead: o.ahead || later, rows: sent ? [...o.rows, sent] : o.rows })
  })
  return (
    <div className="stack">
      <Reduced />
      <Go busy={busy} onClick={go}>Post a batch and withdraw at once</Go>
      {box}
      {out && (
        <>
          <Batch batch={out.batch} />
          <Log rows={out.rows} />
          <KV rows={[["Carol's balance on the main chain", eth(out.got)]]} />
          <State now={out.now} />
          <div className="row">
            <Button disabled={busy} onClick={() => then(true)}>Let the window pass</Button>
            <Button disabled={busy} onClick={() => then(false)}>Withdraw again</Button>
          </div>
          {out.ahead && <ClockNote />}
        </>
      )}
    </div>
  )
}

const challenge = (r: Rollup, batch: Posted, index: number, what: string) => {
  const w = witness(r.genesis, TXS, index)
  return call(what, r.rollup, 'challenge', [0n, batch.txs, batch.roots, BigInt(index), w.sender, w.senderProof, w.receiver, w.receiverProof], node(2))
}

const FraudView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ r: Rollup; batch: Posted; check?: Check; rows: Sent[]; now: Now; proven?: boolean }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    const r = await open(), batch = await post(r, false)
    setOut({ r, batch, rows: [batch.sent], now: await rootsNow(r) })
  })
  const again = () => run(async () => {
    const check = await recompute(out!.r, out!.batch.sent)
    setOut((o) => o && { ...o, check })
  })
  const prove = (index: number) => run(async () => {
    const sent = await challenge(out!.r, out!.batch, index, `Challenge transaction ${index + 1}`)
    const now = await rootsNow(out!.r)
    setOut((o) => o && { ...o, now, rows: [...o.rows, sent], proven: o.proven || sent.ok })
    if (sent.ok) onResult({ executed: '1' })
  })
  return (
    <div className="stack">
      <Reduced>Large rollups narrow a long computation down to a single instruction before the chain executes it.</Reduced>
      <Go busy={busy} onClick={go}>Post a batch with a false root</Go>
      {box}
      {out && (
        <>
          <Batch batch={out.batch} check={out.check} />
          <div className="row">
            <Button kind={out.check ? undefined : 'primary'} disabled={busy} onClick={again}>Recompute it yourself</Button>
            {out.check && TXS.map((_, i) => <Button key={i} disabled={busy || out.proven} onClick={() => prove(i)}>Challenge {i + 1}</Button>)}
          </div>
          <Log rows={out.rows} />
          <State now={out.now} />
          {out.proven && <Note>The contract executed transaction 2 alone, from proofs of the two accounts it touches, and got another root than the posted one. The batch is gone, and the sequencer's bond went to the challenger. The other transactions were not executed on the chain.</Note>}
        </>
      )}
    </div>
  )
}

const UnwatchedView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ r: Rollup; batch: Posted; rows: Sent[]; now: Now; took: bigint }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    const r = await open(), batch = await post(r, false)
    await dayAhead()
    const late = await challenge(r, batch, 1, 'Challenge transaction 2, a day late')
    const state = batch.states.at(-1)!
    const taken = await call('Mallory withdraws', r.rollup, 'withdraw', [3, state[3], proofOf(state, 3)])
    const took = await balance(r.users[3].address)
    setOut({ r, batch, rows: [batch.sent, late, taken], now: await rootsNow(r), took })
    onResult({ taken: String(took / E) })
  })
  const alice = () => run(async () => {
    const { r, batch } = out!, state = batch.states.at(-1)!
    const sent = await call('Alice tries to withdraw', r.rollup, 'withdraw', [0, state[0], proofOf(state, 0)])
    setOut((o) => o && { ...o, rows: [...o.rows, sent] })
  })
  return (
    <div className="stack">
      <Reduced>Real optimistic rollups wait about a week.</Reduced>
      <Go busy={busy} onClick={go}>Post a false root and let nobody look</Go>
      {box}
      {out && (
        <>
          <Batch batch={out.batch} />
          <Log rows={out.rows} />
          <KV rows={[['Mallory deposited', '0 ETH'], ['Mallory holds on the main chain', <Badge tone="critical">{eth(out.took)}</Badge>]]} />
          <State now={out.now} />
          <div><Button disabled={busy} onClick={alice}>Let Alice try to withdraw</Button></div>
          <ClockNote />
        </>
      )}
    </div>
  )
}

export const ROLLUP_VIEWS: Record<string, LabView> = { 'roll-batch': BatchView, 'roll-withdraw': WithdrawView, 'roll-fraud': FraudView, 'roll-unwatched': UnwatchedView }
