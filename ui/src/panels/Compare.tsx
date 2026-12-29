import { useState, type ReactNode } from 'react'
import type { Hex } from 'viem'
import { Badge, Button, Empty, ErrorBox, Field, Input, NeedsNode, Note, Select } from '../components/ui'
import { ensureNode } from '../lib/chain'
import { clock, int, short } from '../lib/format'
import { debug, shared, toast, useStore } from '../store'
import type { Contract } from '../types'
import { addToCompare, again, clear, put, title, useCompare, type Side, type Slot, type Which } from './cmp-state'
import { Result } from './cmp-view'
import { extras, latestTransaction } from './dbg-load'
import { Rerun } from './dbg-rerun'
import './Debugger.css'
import './Compare.css'

async function latest() {
  await ensureNode()
  const hash = await latestTransaction()
  if (!hash) throw new Error('No transactions yet. Send one from the Contracts panel first.')
  return { kind: 'tx' as const, hash }
}

export default function Compare() {
  const { a, b } = useCompare()
  const running = useStore((s) => s.node.running)
  if (!a)
    return (
      <div className="cmp fill">
        <div className="grow">
          <Empty icon="layers" title="Nothing to compare yet">
            <p>Put two executions side by side: two transactions, a transaction and a replay with other inputs or code, or a test before and after an edit. Start with one here, or use Compare in the Transaction panel or the debugger.</p>
            {running ? <ByHash which="a" /> : <Button kind="primary" icon="play" onClick={ensureNode}>Start Anvil</Button>}
          </Empty>
        </div>
      </div>
    )
  return (
    <div className="cmp fill">
      <div className="cmp-sides">
        <Card which="a" slot={a} />
        {b ? <Card which="b" slot={b} /> : <div className="cmp-side muted"><div className="row"><span className="cmp-tag">B</span>Choose what to compare with, below.</div></div>}
      </div>
      {a.side && b?.side ? <Result a={a.side} b={b.side} /> : (
        <div className="grow pad">
          {!b && a.side && <Choose a={a} side={a.side} />}
          {(a.loading || b?.loading) && <Empty title="Tracing…">Running the EVM with every step recorded.</Empty>}
        </div>
      )}
    </div>
  )
}

function Card({ which, slot }: { which: Which; slot: Slot }) {
  const run = slot.side?.run
  const running = useStore((s) => s.node.running)
  const needsNode = slot.target.kind !== 'test' && !running
  return (
    <section className="cmp-side" aria-label={`Run ${which.toUpperCase()}`}>
      <div className="row">
        <span className="cmp-tag">{which.toUpperCase()}</span>
        <b className="cmp-name">{title(slot)}</b>
        <span className="spacer" />
        <Button small kind="ghost" icon="refresh" aria-label="Run again" disabled={slot.loading || needsNode} title={slot.target.kind === 'test' ? 'Build and run the test again' : 'Trace it again'} onClick={() => again(which)} />
        <Button small kind="ghost" icon="bug" aria-label="Debug" title="Open this run in the debugger" onClick={() => debug(slot.target)} />
        <Button small kind="ghost" icon="cross" aria-label="Remove" title="Remove" onClick={() => clear(which)} />
      </div>
      {slot.loading && <span className="muted">Tracing…</span>}
      {run && (
        <div className="row">
          {run.trace.failed ? <Badge tone="critical">Reverted</Badge> : <Badge tone="good">Succeeded</Badge>}
          {run.reason && <span className="bad">{run.reason}</span>}
          <span className="muted">{int(run.trace.gas)} gas · {int(run.steps.length)} steps</span>
          {slot.target.kind === 'test' && <span className="muted">run at {clock(slot.side!.at, true)}</span>}
          {run.trace.truncated && <Badge tone="warning">Only the first steps were recorded</Badge>}
          {!!run.trace.skipped && <Badge tone="warning">Only the end is shown: {int(run.trace.skipped)} steps are left out</Badge>}
        </div>
      )}
      {run?.doubt && <Note tone="warning">{run.doubt}</Note>}
      {slot.error && <ErrorBox error={slot.error} />}
    </section>
  )
}

/** A transaction by hash, or the latest one. */
function ByHash({ which }: { which: Which }) {
  const [text, setText] = useState('')
  const open = () => {
    const hash = text.trim()
    if (!/^0x[0-9a-f]{64}$/i.test(hash)) return toast('error', 'A transaction hash is 0x followed by 64 hex digits.')
    const target = { kind: 'tx' as const, hash: hash as Hex }
    if (which === 'a') addToCompare(target)
    else void put('b', target)
  }
  return (
    <form className="toolbar" onSubmit={(e) => { e.preventDefault(); open() }}>
      <Input mono aria-label={`Transaction hash for ${which.toUpperCase()}`} placeholder="Paste a transaction hash" value={text} onValue={setText} />
      <Button small type="submit" disabled={!text.trim()}>Open</Button>
      <Button small kind={which === 'a' ? 'primary' : undefined} onClick={async () => { const t = await latest(); if (which === 'a') addToCompare(t); else void put('b', t) }}>Latest transaction</Button>
    </form>
  )
}

const Block = ({ title: heading, children }: { title: string; children: ReactNode }) => (
  <section className="section"><header><h3>{heading}</h3></header>{children}</section>
)

/** Ways to make the second run from the first. */
function Choose({ a, side }: { a: Slot; side: Side }) {
  const running = useStore((s) => s.node.running)
  const { run } = side
  const same = () => void put('b', a.target, a.code)
  if (a.target.kind === 'test')
    return (
      <div className="cmp-choose stack">
        <Block title="The same test after an edit">
          <p className="muted">Run A is kept as it is. Edit the test or a contract, save, then run it again as B.</p>
          <div className="row"><Button kind="primary" icon="play" onClick={same}>Run again as B</Button></div>
        </Block>
        <p className="muted">To compare with another test, open it with Debug opcodes and press Compare in the debugger.</p>
      </div>
    )
  if (!running) return <NeedsNode why="Running the second side needs the node the first one came from." onStart={ensureNode} />
  return (
    <div className="cmp-choose stack">
      <Block title="Another transaction"><ByHash which="b" /></Block>
      <Rerun run={run} onTarget={(t) => void put('b', t)} />
      {run.to && a.target.kind !== 'code' && <OtherCode side={side} />}
    </div>
  )
}

/** The same call with other code at the recipient, such as a rebuilt or upgraded contract. */
function OtherCode({ side }: { side: Side }) {
  useStore((s) => s.contracts)
  const { run } = side
  const known = shared.known().filter((c) => /^0x([0-9a-f]{2})+$/i.test(c.deployedBytecode))
  const current = side.contracts[run.to!.toLowerCase()]
  const key = (c: Contract) => `${c.lab ? 'lab:' : ''}${c.source}:${c.name}`
  const [chosen, setChosen] = useState<string>()
  // After a rebuild the same name is what one wants to try.
  const contract = known.find((c) => key(c) === chosen) ?? known.find((c) => c.name === current?.name && !c.lab) ?? known[0]
  if (!contract) return null
  const simulate = () => {
    const target = { kind: 'call' as const, request: { from: run.from, to: run.to!, data: run.input, value: `0x${run.value.toString(16)}` as Hex, gas: run.gasLimit }, code: contract.deployedBytecode as Hex }
    extras.set(target, { place: run.place })
    void put('b', target, contract)
  }
  return (
    <Block title="The same call against changed code">
      <p className="muted">
        Replaces the code at {current?.name ?? short(run.to!)} with a contract from your last build, for this simulation only. Storage stays as it is. Edit and build first.
      </p>
      <Field label="Code to run"><Select value={key(contract)} onValue={setChosen} options={known.map((c) => ({ value: key(c), label: `${c.name}${c.lab ? ' (lab)' : ''} · ${c.source}` }))} /></Field>
      {Object.keys(contract.immutables ?? {}).length > 0 && <div className="note warning">{contract.name} has immutable variables. Code taken from a build has zeros in their place, so anything that reads them will behave differently.</div>}
      <div className="row"><Button icon="play" onClick={simulate}>Run with this code</Button></div>
    </Block>
  )
}

