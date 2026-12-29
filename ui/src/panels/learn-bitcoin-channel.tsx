// A payment channel in its simplest honest form: a 2-of-2 output, a pair of commitment transactions per
// state, and a revocation key for each old one. Real scripts, signed here, judged by Bitcoin Core.
// The channel keys are made in the page for this chain only.
import { hexToBytes } from '@noble/hashes/utils'
import { useState, type ReactNode } from 'react'
import { create } from 'zustand'
import { Badge, Check, KV, Note, Stat, Stats } from '../components/ui'
import * as b from '../lib/bitcoin-learn'
import { int } from '../lib/format'
import { amount, explain, sats } from './bitcoin-model'
import { ask } from './bitcoin-state'
import { Chain, emptyBlocks, fund, mineOnly, newAddress, scriptOf, send, signed, test, useChainRun } from './learn-bitcoin-node'
import { Run, Table } from './learn-bitcoin-coins'
import type { LabView } from './learn-labs'

const CAPACITY = 1_000_000, FEE = 1000, SWEEP = 500, DELAY = 6
type Side = 'alice' | 'bob'
const other = (s: Side): Side => (s === 'alice' ? 'bob' : 'alice')

interface Party { key: Uint8Array; payout: string; payoutScript: Uint8Array }
/** The version of a state that one side holds, with the other side's signature already on it. */
interface Commitment { draft: b.Draft; script: Uint8Array; revocation: Uint8Array; theirSignature: Uint8Array }
interface State { balance: Record<Side, number>; version: Record<Side, Commitment>; revoked: boolean }
interface Channel { alice: Party; bob: Party; funding: { txid: string; vout: number }; script: Uint8Array; states: State[]; alone?: string; closed?: string }
const useChannel = create<{ channel: Channel | null }>(() => ({ channel: null }))
const keep = (channel: Channel) => useChannel.setState({ channel: { ...channel } })

/** Both versions of a new state, each signed by the side that does not hold it. */
function state(c: Pick<Channel, 'alice' | 'bob' | 'funding' | 'script'>, balance: Record<Side, number>): State {
  const version = (holder: Side): Commitment => {
    const me = c[holder], them = c[other(holder)], revocation = b.newKey()
    const script = b.delayed(b.publicKey(revocation), b.publicKey(them.key), DELAY, b.publicKey(me.key))
    // Alice opened the channel and pays the fee.
    const value = (s: Side) => balance[s] - (s === 'alice' ? FEE : 0)
    const draft: b.Draft = {
      ins: [{ ...c.funding, sequence: 0xfffffffd, witness: [] }],
      outs: [{ sats: value(holder), script: b.p2wsh(script) }, { sats: value(other(holder)), script: them.payoutScript }],
    }
    return { draft, script, revocation, theirSignature: b.signature(b.sighash(draft, 0, c.script, CAPACITY), them.key) }
  }
  return { balance, version: { alice: version('alice'), bob: version('bob') }, revoked: false }
}

/** The holder adds their own signature; then it can be sent. */
function complete(c: Channel, holder: Side, v: Commitment): b.Draft {
  const own = b.signature(b.sighash(v.draft, 0, c.script, CAPACITY), c[holder].key)
  const [first, second] = holder === 'alice' ? [own, v.theirSignature] : [v.theirSignature, own]
  return { ...v.draft, ins: [{ ...v.draft.ins[0], witness: [new Uint8Array(), first, second, c.script] }] }
}

/** Spends the delayed output of a commitment: by the other side with the revocation key, or by the holder. */
function sweep(c: Channel, holder: Side, v: Commitment, how: 'penalty' | 'delay'): b.Draft {
  const who = c[how === 'delay' ? holder : other(holder)], value = v.draft.outs[0].sats
  const draft: b.Draft = { ins: [{ txid: b.txid(v.draft), vout: 0, sequence: how === 'delay' ? DELAY : 0xfffffffd, witness: [] }], outs: [{ sats: value - SWEEP, script: who.payoutScript }] }
  const hash = b.sighash(draft, 0, v.script, value)
  draft.ins[0].witness = how === 'delay'
    ? [b.signature(hash, who.key), new Uint8Array(), v.script]
    : [b.signature(hash, who.key), b.signature(hash, v.revocation), Uint8Array.of(1), v.script]
  return draft
}

async function party(name: string): Promise<Party> {
  const payout = await newAddress(name)
  return { key: b.newKey(), payout, payoutScript: hexToBytes(await scriptOf(payout)) }
}

/** Locks 0.007 BTC of Alice and 0.003 of Bob together. The first commitments are signed before it is sent. */
async function open(): Promise<Channel> {
  const alice = await party('Alice'), bob = await party('Bob')
  const script = b.bothSign(b.publicKey(alice.key), b.publicKey(bob.key))
  const [a, z] = await fund([[await newAddress('Alice'), 800_000], [await newAddress('Bob'), 400_000]])
  const unsigned = await ask<string>('createrawtransaction', [[a, z].map((x) => ({ txid: x.txid, vout: x.vout })), [
    { [b.p2wshAddress(script)]: amount(CAPACITY) },
    { [await newAddress('Alice')]: amount(a.sats - 700_000 - 500) },
    { [await newAddress('Bob')]: amount(z.sats - 300_000 - 500) },
  ]])
  const funding = { txid: (await ask<{ txid: string }>('decoderawtransaction', [unsigned])).txid, vout: 0 }
  const start = state({ alice, bob, funding, script }, { alice: 700_000, bob: 300_000 })
  // Each wallet signs its own input of the same transaction.
  const half = await ask<{ hex: string }>('signrawtransactionwithwallet', [unsigned], 'Alice')
  const both = await signed('Bob', half.hex)
  await send(both.hex)
  await mineOnly([both.txid])
  const channel: Channel = { alice, bob, funding, script, states: [start] }
  // Alice tries to take the coins back with her own signature, twice.
  const back: b.Draft = { ins: [{ ...funding, sequence: 0xfffffffd, witness: [] }], outs: [{ sats: CAPACITY - FEE, script: alice.payoutScript }] }
  const mine = b.signature(b.sighash(back, 0, script, CAPACITY), alice.key)
  back.ins[0].witness = [new Uint8Array(), mine, mine, script]
  const answer = await test(b.serialize(back))
  channel.alone = answer.allowed ? '' : answer['reject-reason'] ?? 'refused'
  return channel
}

/** Two payments from Alice to Bob, none of them sent to the chain. */
function pay(c: Channel) {
  for (const balance of [{ alice: 500_000, bob: 500_000 }, { alice: 200_000, bob: 800_000 }]) {
    c.states.push(state(c, balance))
    // Only now do both give up the state before, by handing over its revocation key.
    c.states.at(-2)!.revoked = true
  }
}

const unspent = async (c: Channel) => !!(await ask<unknown>('gettxout', [c.funding.txid, c.funding.vout, true]))
/** The channel of this session if its coins are still locked, otherwise a new one; with both payments. */
async function ready(): Promise<Channel> {
  const old = useChannel.getState().channel
  const c = old && !old.closed && (await unspent(old)) ? old : await open()
  if (c.states.length === 1) pay(c)
  return c
}

const fundingRows = (c: Channel): [ReactNode, ReactNode][] => [
  ['Funding transaction', <code className="learn-wrap">{c.funding.txid}</code>],
  ['Locked in one output', `${int(CAPACITY)} sat: 700,000 of Alice, 300,000 of Bob`],
  ['Its script', <code className="learn-wrap">2 {hexOf(b.publicKey(c.alice.key))} {hexOf(b.publicKey(c.bob.key))} 2 OP_CHECKMULTISIG</code>],
]
const hexOf = (x: Uint8Array) => Array.from(x, (v) => v.toString(16).padStart(2, '0')).join('')
const Verdict = ({ reason }: { reason: string }) => reason
  ? <><Badge tone="critical">Refused</Badge> {explain(reason)} <span className="mono learn-wrap">{reason}</span></>
  : <Badge tone="good">Accepted</Badge>

const OpenView: LabView = ({ onResult }) => {
  const { channel } = useChannel()
  const { busy, run, box } = useChainRun()
  const go = () => run(async () => {
    const c = await open()
    keep(c)
    onResult({ alone: c.alone ? 'no' : 'yes' })
  })
  return (
    <div className="stack">
      <Run busy={busy} onClick={go}>Lock the coins together</Run>
      {box}
      {channel?.alone !== undefined && (
        <KV rows={[...fundingRows(channel), ['First state, signed before the funding was sent', 'Alice 700,000 sat, Bob 300,000 sat'], ['Alice alone tries to take it back', <Verdict reason={channel.alone} />]]} />
      )}
    </div>
  )
}

const UpdateView: LabView = ({ onResult }) => {
  const { channel } = useChannel()
  const [seen, setSeen] = useState<{ blocks: number; onChain: number }>()
  const { busy, run, box } = useChainRun()
  const go = () => run(async () => {
    setSeen(undefined)
    const old = useChannel.getState().channel
    const c = old && !old.closed && old.states.length === 1 && (await unspent(old)) ? old : await open()
    const height = await ask<number>('getblockcount')
    pay(c)
    keep(c)
    // Looks for every commitment on the chain and among the waiting transactions.
    let onChain = 0
    for (const s of c.states) for (const v of Object.values(s.version)) if (await ask('getrawtransaction', [b.txid(v.draft)]).then(() => true, () => false)) onChain++
    setSeen({ blocks: (await ask<number>('getblockcount')) - height, onChain })
    onResult({ sent: String(onChain) })
  })
  return (
    <div className="stack">
      <Run busy={busy} onClick={go}>Pay Bob twice inside the channel</Run>
      {box}
      {seen && channel && (
        <>
          <Table head={['State', 'Alice', 'Bob', 'Held by A and B', '']} rows={channel.states.map((s, i) => [
            i, int(s.balance.alice), int(s.balance.bob),
            <span className="mono">{b.txid(s.version.alice.draft).slice(0, 8)}…<br />{b.txid(s.version.bob.draft).slice(0, 8)}…</span>,
            s.revoked ? <Badge tone="warning">Revoked</Badge> : <Badge tone="good">Current</Badge>,
          ])} />
          <Stats><Stat label="Commitments on the chain or waiting" value={seen.onChain} sub={`of ${channel.states.length * 2} signed`} /><Stat label="New blocks" value={seen.blocks} /></Stats>
        </>
      )}
    </div>
  )
}

interface Line { what: ReactNode; answer: ReactNode }
const Log = ({ lines }: { lines: Line[] }) => <Table head={['What happened', 'Bitcoin Core']} rows={lines.map((l) => [l.what, l.answer])} />

/** Sends a finished transaction into a block of its own, or says why the node will not have it. */
async function attempt(t: b.Draft) {
  const hex = b.serialize(t), answer = await test(hex)
  if (!answer.allowed) return answer['reject-reason'] ?? 'refused'
  await send(hex)
  await mineOnly([b.txid(t)])
  return ''
}

/** What each side has from the closing transaction and what followed it. */
async function received(c: Channel, txids: string[]) {
  const got = { alice: 0, bob: 0 }
  for (const id of txids) for (let n = 0; n < 2; n++) {
    const out = await ask<{ value: number; scriptPubKey: { address?: string } } | null>('gettxout', [id, n, true])
    for (const s of ['alice', 'bob'] as const) if (out?.scriptPubKey.address === c[s].payout) got[s] += sats(out.value)
  }
  return got
}

const Totals = ({ got }: { got: Record<Side, number> }) => (
  <Stats>
    <Stat label="Alice has received" value={`${int(got.alice)} sat`} />
    <Stat label="Bob has received" value={`${int(got.bob)} sat`} />
    <Stat label="Fees" value={`${int(CAPACITY - got.alice - got.bob)} sat`} />
  </Stats>
)

const CloseView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ lines: Line[]; got: Record<Side, number> }>()
  const { busy, run, box } = useChainRun()
  const go = () => run(async () => {
    setOut(undefined)
    const c = await ready()
    const newest = c.states.at(-1)!.version.alice, commit = complete(c, 'alice', newest), own = sweep(c, 'alice', newest, 'delay')
    const closed = await attempt(commit)
    if (closed) fail(`The node refused the closing transaction: ${closed}`)
    c.closed = 'newest'
    keep(c)
    const early = await attempt(own)
    await emptyBlocks(DELAY - 1)
    const later = await attempt(own)
    setOut({
      lines: [
        { what: 'Alice sends her newest commitment. Bob is paid by it directly.', answer: <Verdict reason="" /> },
        { what: 'Alice tries to take her part, with 1 block on the commitment.', answer: <Verdict reason={early} /> },
        { what: `The same transaction, with ${DELAY} blocks on the commitment.`, answer: <Verdict reason={later} /> },
      ],
      got: await received(c, [b.txid(commit), b.txid(own)]),
    })
    onResult({ early: early ? 'refused' : 'accepted' })
  })
  return (
    <div className="stack">
      <Run busy={busy} onClick={go}>Close with the newest state</Run>
      {box}
      {out && <><Log lines={out.lines} /><Totals got={out.got} /></>}
    </div>
  )
}

const CheatView: LabView = ({ onResult }) => {
  const [away, setAway] = useState(false)
  const [out, setOut] = useState<{ lines: Line[]; got: Record<Side, number>; away: boolean }>()
  const { busy, run, box } = useChainRun()
  const go = () => run(async () => {
    setOut(undefined)
    const c = await ready()
    const old = c.states[0].version.alice, commit = complete(c, 'alice', old)
    const penalty = sweep(c, 'alice', old, 'penalty'), own = sweep(c, 'alice', old, 'delay')
    const sent = await attempt(commit)
    if (sent) fail(`The node refused the old commitment: ${sent}`)
    c.closed = 'old'
    keep(c)
    const lines: Line[] = [{ what: 'Alice sends the commitment of state 0, where she had 700,000.', answer: <Verdict reason="" /> }]
    if (away) {
      await emptyBlocks(DELAY - 1)
      lines.push({ what: `Bob does not look. After ${DELAY} blocks, Alice takes her old part.`, answer: <Verdict reason={await attempt(own)} /> })
      lines.push({ what: 'Bob uses the revocation key, too late.', answer: <Verdict reason={await attempt(penalty)} /> })
    } else {
      lines.push({ what: 'Alice tries to take her part at once.', answer: <Verdict reason={await attempt(own)} /> })
      lines.push({ what: 'Bob sees it and takes that part with his key and the revocation key of state 0.', answer: <Verdict reason={await attempt(penalty)} /> })
    }
    const got = await received(c, [b.txid(commit), b.txid(penalty), b.txid(own)])
    setOut({ lines, got, away })
    // The delayed part is Alice's old 700,000: whoever got it shows in the totals.
    // The question is about a Bob who is watching.
    if (!away) onResult({ taker: got.bob > 900_000 ? 'bob' : 'alice' })
  })
  return (
    <div className="stack">
      <Check checked={away} onValue={setAway}>Bob does not look at the chain for {DELAY} blocks</Check>
      <Run busy={busy} onClick={go}>Alice cheats: send the old state</Run>
      {box}
      {out && (
        <>
          <Log lines={out.lines} />
          <Totals got={out.got} />
          {out.away ? <Note tone="warning">The cheat worked: Alice has more than her 200,000. A penalty only protects somebody who is watching in time.</Note>
            : <Note tone="good">The cheat cost Alice everything she had in the channel.</Note>}
        </>
      )}
    </div>
  )
}

const fail = (m: string): never => { throw new Error(m) }
const onChain = (View: LabView): LabView => function ChainView(p) { return <Chain><View {...p} /></Chain> }
export const CHANNEL_VIEWS: Record<string, LabView> = { open: onChain(OpenView), update: onChain(UpdateView), close: onChain(CloseView), cheat: onChain(CheatView) }
