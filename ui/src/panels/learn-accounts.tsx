// Smart accounts and rollups. Widgets for the lessons in learn-lessons-accounts.ts. Here: an account
// made of code, and operations that somebody else sends.
import { useState, type ReactNode } from 'react'
import { decodeEventLog, encodeFunctionData, zeroAddress, type Abi, type Hex } from 'viem'
import { Badge, Button, Field, Input, KV, Note } from '../components/ui'
import { read } from '../lib/chain'
import { eth, int, short } from '../lib/format'
import type { RpcReceipt } from '../types'
import { DELEGATION_VIEWS } from './learn-accounts-7702'
import { ROLLUP_VIEWS } from './learn-accounts-rollup'
import { balance, call, ClockNote, contract, dayAhead, ether, feeOf, fresh, Go, Log, must, node, nonceOf, pay, put, type Sent } from './learn-accounts-run'
import { useRun } from './learn-common'
import type { LabView } from './learn-labs'
import './learn-accounts.css'

type Put = Awaited<ReturnType<typeof put>>
type Key = ReturnType<typeof fresh>
interface Call { to: Hex; value: bigint; data: Hex }
const E = 10n ** 18n
const give = (to: Hex, value: bigint): Call => ({ to, value, data: '0x' })
const Wrap = ({ children }: { children: ReactNode }) => <code className="learn-wrap">{children}</code>

const PlainView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ from: Hex; before: number; after: number; rows: Sent[] }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    const from = node(0), before = await nonceOf(from), rows: Sent[] = []
    for (const name of ['Alice', 'Bob', 'Carol']) rows.push(await pay(fresh().address, E / 10n, from).then((s) => ({ ...s, what: `Pay ${name} 0.1 ETH` })))
    const after = await nonceOf(from)
    setOut({ from, before, after, rows })
    onResult({ rise: String(after - before) })
  })
  return (
    <div className="stack">
      <Go busy={busy} onClick={go}>Pay three people</Go>
      {box}
      {out && (
        <>
          <Log rows={out.rows} />
          <KV rows={[
            ['Sender', <Wrap>{out.from}</Wrap>],
            ['Its nonce', `${out.before} before, ${out.after} after`],
            ['Gas paid by the sender', eth(out.rows.reduce((n, r) => n + feeOf(r.receipt), 0n), 8)],
          ]} />
          <Note>Each payment was a transaction of its own, signed by the same key and paid for by the same sender. Had the second one failed, the first would have stayed.</Note>
        </>
      )}
    </div>
  )
}

/** A contract account with 10 ETH, its two keys, and nothing for those keys to pay gas with. */
async function open(limit: bigint) {
  const owner = fresh(), second = fresh()
  const account = await put('SmartAccount', [owner.address, second.address, limit, zeroAddress], 10n * E)
  return { account, owner, second }
}
type Opened = Awaited<ReturnType<typeof open>>
async function signed(o: Opened, key: Key, calls: Call[]) {
  return key.sign({ hash: await read<Hex>(o.account, 'digest', [calls]) })
}

const BatchView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<Opened & { calls: Call[]; signature: Hex; rows: Sent[]; got: bigint[]; keyHolds: bigint; count: number }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    const o = await open(E)
    const calls = [1n, 2n, 3n].map((n) => give(fresh().address, (n * E) / 10n))
    const signature = await signed(o, o.owner, calls)
    const sent = await must(call('Three payments in one', o.account, 'execute', [calls, signature], node(1)))
    const got = await Promise.all(calls.map((c) => balance(c.to)))
    const count = Number(await read<bigint>(o.account, 'nonce'))
    setOut({ ...o, calls, signature, rows: [sent], got, keyHolds: await balance(o.owner.address), count })
    onResult({ transactions: '1' })
  })
  const again = (what: string, change: boolean) => run(async () => {
    const calls = change ? out!.calls.map((c) => ({ ...c, value: c.value * 10n })) : out!.calls
    const sent = await call(what, out!.account, 'execute', [calls, out!.signature], node(1))
    setOut((o) => o && { ...o, rows: [...o.rows, sent] })
  })
  return (
    <div className="stack">
      <Go busy={busy} onClick={go}>Deploy the account and pay three people</Go>
      {box}
      {out && (
        <>
          <KV rows={[
            ['Contract account', <Wrap>{out.account.address}</Wrap>],
            ['Key that signed', <><Wrap>{out.owner.address}</Wrap>, holding {eth(out.keyHolds)}</>],
            ['Sent by', <><Wrap>{node(1)}</Wrap>, which paid the gas</>],
            ['Received', out.got.map((g) => eth(g)).join(', ')],
            ['Batches the account has run', int(out.count)],
          ]} />
          <Log rows={out.rows} />
          <div className="row">
            <Button disabled={busy} onClick={() => again('The same signature again', false)}>Send the signature again</Button>
            <Button disabled={busy} onClick={() => again('Ten times the amounts, same signature', true)}>Raise the amounts after signing</Button>
          </div>
        </>
      )}
    </div>
  )
}

const LimitView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<Opened & { rows: Sent[]; left: bigint; holds: bigint }>()
  const [amount, setAmount] = useState('0.4'), [ahead, setAhead] = useState(false)
  const { busy, run, box } = useRun()
  const show = async (o: Opened, rows: Sent[]) => setOut({ ...o, rows, left: await read<bigint>(o.account, 'leftToday'), holds: await balance(o.account.address) })
  const send = async (o: Opened, key: Key, calls: Call[], what: string) => call(what, o.account, 'execute', [calls, await signed(o, key, calls)], node(1))
  const go = () => run(async () => {
    const o = await open(E), rows: Sent[] = []
    for (let i = 1; i <= 3; i++) rows.push(await send(o, o.second, [give(fresh().address, (4n * E) / 10n)], `Second key pays 0.4 ETH (${i})`))
    setAhead(false)
    await show(o, rows)
    onResult({ through: String(rows.filter((r) => r.ok).length) })
  })
  const then = (who: 'owner' | 'second', calls: () => Call[], what: string) => run(async () => {
    await show(out!, [...out!.rows, await send(out!, out![who], calls(), what)])
  })
  const later = () => run(async () => {
    await dayAhead()
    setAhead(true)
    await show(out!, out!.rows)
  })
  // A contract call: the second key may not make one, whatever it moves.
  const poke = () => [{ to: out!.account.address, value: 0n, data: encodeFunctionData({ abi: contract('Board').abi as Abi, functionName: 'poke' }) }]
  return (
    <div className="stack">
      <Go busy={busy} onClick={go}>Try three payments of 0.4 ETH</Go>
      {box}
      {out && (
        <>
          <KV rows={[['Limit of the second key', '1 ETH a day'], ['Left today', eth(out.left)], ['The account holds', eth(out.holds)]]} />
          <Log rows={out.rows} />
          <div className="row end">
            <div className="learn-narrow"><Field label="Amount in ETH"><Input mono value={amount} onValue={setAmount} /></Field></div>
            <Button disabled={busy} onClick={() => then('second', () => [give(fresh().address, ether(amount))], `Second key pays ${amount} ETH`)}>Pay with the second key</Button>
            <Button disabled={busy} onClick={() => then('owner', () => [give(fresh().address, ether(amount))], `Owner pays ${amount} ETH`)}>Pay with the owner's key</Button>
          </div>
          <div className="row">
            <Button disabled={busy} onClick={() => then('second', () => [1, 2].map(() => give(fresh().address, (6n * E) / 10n)), 'Second key: two times 0.6 ETH in one batch')}>Split it into one batch</Button>
            <Button disabled={busy} onClick={() => then('second', poke, 'Second key calls a function')}>Let the second key call a function</Button>
            <Button disabled={busy} onClick={later}>Move the clock one day ahead</Button>
          </div>
          {ahead && <ClockNote />}
        </>
      )}
    </div>
  )
}

// ---- operations ----

interface Op { account: Hex; nonce: bigint; data: Hex; callGas: bigint; maxFee: bigint; paymaster: Hex; signature: Hex }
interface World { entry: Put; board: Put; account: Put; owner: Key; bundler: Hex }

async function world(holds = 0n): Promise<World> {
  const owner = fresh()
  const entry = await put('MiniEntryPoint'), board = await put('Board')
  const account = await put('SmartAccount', [owner.address, zeroAddress, 0n, entry.address], holds)
  return { entry, board, account, owner, bundler: node(1) }
}
const deposit = (w: World, who: Hex) => must(call('Deposit 0.1 ETH at the entry point', w.entry, 'depositFor', [who], node(0), E / 10n))
const poke = (w: World): Call => ({ to: w.board.address, value: 0n, data: encodeFunctionData({ abi: w.board.contract.abi as Abi, functionName: 'poke' }) })

/** The operation as the owner signs it. */
async function operation(w: World, calls: Call[], paymaster: Hex = zeroAddress, signer: Key = w.owner): Promise<Op> {
  const op: Op = {
    account: w.account.address, nonce: await read<bigint>(w.entry, 'nonces', [w.account.address]),
    data: encodeFunctionData({ abi: w.account.contract.abi as Abi, functionName: 'run', args: [calls] }),
    // Enough for a few new slots, also since Glamsterdam.
    callGas: 600_000n, maxFee: E / 100n, paymaster, signature: '0x',
  }
  return { ...op, signature: await signer.sign({ hash: await read<Hex>(w.entry, 'hashOf', [op]) }) }
}
const bundle = (w: World, op: Op, what = 'Bundler sends the operation') => call(what, w.entry, 'handleOps', [[op], w.bundler], w.bundler)

function handled(w: World, r: RpcReceipt) {
  for (const log of r.logs) {
    if (log.address.toLowerCase() !== w.entry.address.toLowerCase()) continue
    const d = decodeEventLog({ abi: w.entry.contract.abi as Abi, data: log.data, topics: log.topics as [Hex, ...Hex[]] })
    if (d.eventName === 'Handled') return d.args as unknown as { success: boolean; fee: bigint; payer: Hex }
  }
}

/** What the bundler paid for the transaction, and what came back to it. */
const Bundler = ({ w, sent }: { w: World; sent: Sent }) => {
  const paid = feeOf(sent.receipt), got = handled(w, sent.receipt)?.fee ?? 0n
  return <KV rows={[['Bundler paid for gas', eth(paid, 8)], ['Bundler received', eth(got, 8)], ['Bundler gained or lost', <Badge tone={got >= paid ? 'good' : 'critical'}>{got >= paid ? '+' : '−'}{eth(got >= paid ? got - paid : paid - got, 8)}</Badge>]]} />
}
const OpCard = ({ op }: { op: Op }) => (
  <details><summary>The signed operation</summary><pre className="output learn-output">{JSON.stringify(op, (_, v) => (typeof v === 'bigint' ? String(v) : v), 2)}</pre></details>
)
const Reduced = () => <Note>MiniEntryPoint is a reduced version, written for this lesson. Do not use it for real money.</Note>

const SelfPayView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ w: World; op: Op; sent: Sent; keyBefore: bigint; keyAfter: bigint; left: bigint; caller: Hex }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    const w = await world()
    await deposit(w, w.account.address)
    const keyBefore = await balance(w.owner.address)
    const op = await operation(w, [poke(w)])
    const sent = await must(bundle(w, op))
    const keyAfter = await balance(w.owner.address)
    setOut({ w, op, sent, keyBefore, keyAfter, left: await read<bigint>(w.entry, 'deposits', [w.account.address]), caller: await read<Hex>(w.board, 'lastCaller') })
    onResult({ spent: String(keyBefore - keyAfter) })
  })
  return (
    <div className="stack">
      <Reduced />
      <Go busy={busy} onClick={go}>Sign an operation and have it sent</Go>
      {box}
      {out && (
        <>
          <KV rows={[
            ['Signing key', <><Wrap>{out.w.owner.address}</Wrap>: {eth(out.keyBefore)} before, {eth(out.keyAfter)} after</>],
            ["Account's deposit", `0.1 ETH before, ${eth(out.left, 8)} after`],
            ['The board was called by', <><Wrap>{short(out.caller, 6)}</Wrap> {out.caller.toLowerCase() === out.w.account.address.toLowerCase() ? '(the account)' : ''}</>],
          ]} />
          <Log rows={[out.sent]} />
          <Bundler w={out.w} sent={out.sent} />
          <OpCard op={out.op} />
        </>
      )}
    </div>
  )
}

const PaymasterView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ w: World; paymaster: Put; rows: Sent[]; before: bigint; after: bigint; own: bigint }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    const w = await world(), paymaster = await put('Paymaster')
    await deposit(w, paymaster.address)
    await must(call('Paymaster lists the account', paymaster, 'allow', [w.account.address]))
    const before = await read<bigint>(w.entry, 'deposits', [paymaster.address])
    const sent = await must(bundle(w, await operation(w, [poke(w)], paymaster.address)))
    const after = await read<bigint>(w.entry, 'deposits', [paymaster.address])
    const own = (await balance(w.account.address)) + (await read<bigint>(w.entry, 'deposits', [w.account.address])) + (await balance(w.owner.address))
    // The account and its key started with nothing, so what they hold now is what they could have paid with.
    setOut({ w, paymaster, rows: [sent], before, after, own })
    onResult({ own: String(own) })
  })
  const stranger = () => run(async () => {
    const w = { ...out!.w, account: await put('SmartAccount', [out!.w.owner.address, zeroAddress, 0n, out!.w.entry.address]) }
    const sent = await bundle(w, await operation(w, [poke(w)], out!.paymaster.address), 'An account that is not on the list')
    setOut((o) => o && { ...o, rows: [...o.rows, sent] })
  })
  return (
    <div className="stack">
      <Reduced />
      <Go busy={busy} onClick={go}>Send with a paymaster</Go>
      {box}
      {out && (
        <>
          <KV rows={[
            ["Paymaster's deposit", `${eth(out.before, 8)} before, ${eth(out.after, 8)} after`],
            ['The account and its key hold', eth(out.own)],
          ]} />
          <Log rows={out.rows} />
          <Bundler w={out.w} sent={out.rows[0]} />
          <div><Button disabled={busy} onClick={stranger}>Try an account that is not on the list</Button></div>
        </>
      )}
    </div>
  )
}

const FailView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ w: World; sent: Sent; success: boolean; nonce: bigint; left: bigint }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    const w = await world(E)
    await deposit(w, w.account.address)
    const op = await operation(w, [poke(w), give(fresh().address, 5n * E)])
    const sent = await must(bundle(w, op, 'Operation that pays 5 ETH from 1 ETH'))
    const h = handled(w, sent.receipt)!
    setOut({ w, sent, success: h.success, nonce: await read<bigint>(w.entry, 'nonces', [w.account.address]), left: await read<bigint>(w.entry, 'deposits', [w.account.address]) })
    onResult({ paid: h.fee > 0n ? 'yes' : 'no' })
  })
  return (
    <div className="stack">
      <Reduced />
      <Go busy={busy} onClick={go}>Send an operation whose call fails</Go>
      {box}
      {out && (
        <>
          <Log rows={[out.sent]} />
          <KV rows={[
            ['The operation itself', <Badge tone={out.success ? 'good' : 'critical'}>{out.success ? 'Succeeded' : 'Failed in execution'}</Badge>],
            ["Account's deposit", `0.1 ETH before, ${eth(out.left, 8)} after`],
            ["Account's next nonce", String(out.nonce)],
          ]} />
          <Bundler w={out.w} sent={out.sent} />
          <Note>The transaction succeeded although the operation in it did not. The signature was good, so the account had agreed to be charged. Both calls of the operation were undone, the harmless one too.</Note>
        </>
      )}
    </div>
  )
}

const RefusedView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ w: World; rows: Sent[]; op?: Op }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    const w = await world()
    await deposit(w, w.account.address)
    const sent = await bundle(w, await operation(w, [poke(w)], zeroAddress, fresh()), 'Operation signed by a stranger')
    setOut({ w, rows: [sent] })
    onResult({ received: String(handled(w, sent.receipt)?.fee ?? 0n) })
  })
  const replay = () => run(async () => {
    const op = await operation(out!.w, [poke(out!.w)])
    const first = await must(bundle(out!.w, op, 'A good operation'))
    const second = await bundle(out!.w, op, 'The same operation again')
    setOut((o) => o && { ...o, op, rows: [...o.rows, first, second] })
  })
  const last = out?.rows.at(-1)
  return (
    <div className="stack">
      <Reduced />
      <Go busy={busy} onClick={go}>Send an operation with a wrong signature</Go>
      {box}
      {out && last && (
        <>
          <Log rows={out.rows} />
          <div className="muted">The last transaction, for the bundler</div>
          <Bundler w={out.w} sent={last} />
          <div><Button disabled={busy} onClick={replay}>Replay a handled operation</Button></div>
          {out.op && <OpCard op={out.op} />}
          <Note>A real bundler simulates each operation before sending it, and drops those that would fail the check. For that to be reliable, ERC-4337 restricts what validation may read, so that the answer does not change between the simulation and the block.</Note>
        </>
      )}
    </div>
  )
}

export const ACCOUNTS_VIEWS: Record<string, LabView> = {
  plain: PlainView, batch: BatchView, limit: LimitView,
  'op-self': SelfPayView, 'op-paymaster': PaymasterView, 'op-failed': FailView, 'op-refused': RefusedView,
  ...DELEGATION_VIEWS, ...ROLLUP_VIEWS,
}
