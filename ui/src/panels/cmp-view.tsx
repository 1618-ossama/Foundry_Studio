/** What the two runs have in common and where they part. */
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { LabelScope } from '../components/labels'
import { Badge, Button, cx, Empty, Slider, Tabs, Toolbar } from '../components/ui'
import { decodeCall, decodeLog, functionOf } from '../lib/abi'
import { int, short } from '../lib/format'
import { layoutsOf, workedIn } from '../lib/proxy'
import { nameOf } from '../lib/names'
import { opClass } from '../lib/opcodes'
import { shared } from '../store'
import type { Hex } from 'viem'
import { align, diffEvents, diffWrites, events, frameGas, ONLY_A, ONLY_B, SAME, VALUE, type Alignment, type FramePair, type Log, type Write } from './cmp-align'
import { swap, type Side } from './cmp-state'
import { creationName, sourceAt } from './dbg-creation'
import { explain } from './dbg-explain'
import { ROW, VirtualList } from './dbg-list'
import { isMapped, isOwnCode, SourcePane } from './dbg-source'
import { StackView } from './dbg-state'
import { preimages, slotNamer, word, type Frame } from './dbg-trace'

const contractAt = (s: Side, a: Hex | null | undefined) => (a ? s.contracts[a.toLowerCase()] : undefined)
function shownName(s: Side, a: Hex | null): string {
  if (!a) return 'new contract'
  const n = BigInt(a)
  if (n > 0n && n <= 0x11n) return `precompile ${n}`
  return nameOf(s.labels, a) ?? contractAt(s, a)?.name ?? short(a)
}
const known = (s: Side, a: Hex | null) => {
  const own = contractAt(s, a)
  return own ? [own, ...shared.known()] : shared.known()
}
const clip = (v: string) => (v.length > 24 ? `${v.slice(0, 10)}…${v.slice(-6)}` : v)
function frameName(s: Side, f: Frame): string {
  if (f.type.startsWith('CREATE')) return creationName(f, s.labels, f.storageAddress ? shownName(s, f.storageAddress) : 'contract', clip)
  const target = shownName(s, f.codeAddress)
  const d = f.input === undefined ? undefined : decodeCall(f.input, known(s, f.codeAddress))
  if (!d) {
    const name = f.selector && functionOf(f.selector, known(s, f.codeAddress))
    return `${target}${name ? `.${name}(…)` : f.input && f.input !== '0x' ? `.${f.input.slice(0, 10)}` : ''}`
  }
  const args = d.args.map((a) => clip(a.value)).join(', ')
  return `${target}.${d.name}(${args})`
}

const delta = (from: number, to: number) => (from === to ? 'no change' : `${to > from ? '+' : '−'}${int(Math.abs(to - from))}`)

type Tab = 'steps' | 'frames' | 'writes' | 'events'

export function Result({ a, b }: { a: Side; b: Side }) {
  const al = useMemo(() => align(a.run, b.run), [a, b])
  const [row, setRow] = useState(0)
  const [tab, setTab] = useState<Tab>('steps')
  // A new pair opens where it first differs.
  useEffect(() => setRow(Math.max(0, al.split >= 0 ? al.split - 1 : al.value)), [al])
  const at = Math.min(row, Math.max(0, al.a.length - 1))
  const seek = (r: number) => { setRow(Math.min(al.a.length - 1, Math.max(0, r))); setTab('steps') }
  const writes = useMemo(() => diffWrites(a.run, b.run), [a, b])
  const logs = useMemo(() => diffEvents(events(a.run, a.run.trace.memory), events(b.run, b.run.trace.memory)), [a, b])
  return (
    <>
      <Summary a={a} b={b} al={al} seek={seek} />
      <div className="cmp-tabs">
        <Tabs value={tab} onValue={setTab} tabs={[
          { id: 'steps', label: 'Steps' }, { id: 'frames', label: 'Call frames', count: al.frames.length },
          { id: 'writes', label: 'Storage writes that differ', count: writes.length },
          { id: 'events', label: 'Events that differ', count: logs.filter((l) => !l.a || !l.b).length },
        ]} />
      </div>
      {tab === 'steps' ? <Steps a={a} b={b} al={al} row={at} seek={seek} />
        : tab === 'frames' ? <Frames a={a} b={b} al={al} seek={seek} />
        : tab === 'writes' ? <Writes a={a} b={b} diff={writes} />
        : <Events a={a} b={b} diff={logs} />}
    </>
  )
}

function Summary({ a, b, al, seek }: { a: Side; b: Side; al: Alignment; seek: (r: number) => void }) {
  const x = a.run, y = b.run
  const outcome = (s: Side) => (s.run.trace.failed ? `reverted${s.run.reason ? ` (${s.run.reason})` : ''}` : 'succeeded')
  /** The last instruction both ran before row `r`. */
  const before = (r: number) => {
    for (let n = r - 1; n >= 0; n--) if (al.a[n] >= 0 && al.b[n] >= 0) return n
    return -1
  }
  const where = (r: number) => {
    const i = al.a[r], s = x.steps[i]
    return `step ${int(i + 1)} of A, step ${int(al.b[r] + 1)} of B: ${s.op} at pc ${s.pc} in ${shownName(a, s.codeAddress)}`
  }
  const cause = al.split >= 0 ? before(al.split) : -1
  const returns = x.trace.returnValue === y.trace.returnValue ? 'the same' : 'different'
  return (
    <div className="cmp-summary" role="status">
      <div className="row">
        <strong>{outcome(a) === outcome(b) ? `Both ${outcome(a)}` : `A ${outcome(a)}, B ${outcome(b)}`}</strong>
        <span>Gas {int(x.trace.gas)} → {int(y.trace.gas)} ({delta(x.trace.gas, y.trace.gas)})</span>
        <span title={`A: ${x.trace.returnValue}\nB: ${y.trace.returnValue}`}>Return data {returns}</span>
        <span className="spacer" />
        <Button small kind="ghost" onClick={swap}>Swap A and B</Button>
      </div>
      {al.split >= 0 ? (
        <div className="row">
          <span>Paths split after {cause >= 0 ? where(cause) : 'the start'}.</span>
          <Button small onClick={() => seek(cause >= 0 ? cause : al.split)}>Go to the split</Button>
        </div>
      ) : <div>Both run the same instructions in the same order.</div>}
      {al.value >= 0 && (
        <div className="row">
          <span>First different value at {where(al.value)}.</span>
          <Button small onClick={() => seek(al.value)}>Go to it</Button>
        </div>
      )}
      {al.split < 0 && al.value < 0 && <div>Every instruction saw the same values.</div>}
      {al.codeDiffers && <div className="muted">The two ran different bytecode, so instructions are matched by opcode and jump targets are not counted as differences.</div>}
      {(!x.trace.memory || !y.trace.memory) && <div className="muted">Memory was too large to record, so call arguments and event data are not compared.</div>}
      {!!(x.trace.skipped || y.trace.skipped || x.trace.truncated || y.trace.truncated) && <div className="muted">Steps are missing from a run. Differences in steps, writes and events may only mean that.</div>}
    </div>
  )
}

const MARK = { [SAME]: '', [VALUE]: '≠', [ONLY_A]: '−', [ONLY_B]: '+' } as Record<number, string>
const MEANING = { [SAME]: 'Same in both', [VALUE]: 'Same instruction, different values', [ONLY_A]: 'Only A runs this', [ONLY_B]: 'Only B runs this' } as Record<number, string>

function Steps({ a, b, al, row, seek }: { a: Side; b: Side; al: Alignment; row: number; seek: (r: number) => void }) {
  const last = al.a.length - 1
  /** For each row, the latest step of either run: where a run waits while the other goes on alone. */
  const [waitA, waitB] = useMemo(() => [al.a, al.b].map((col) => {
    let v = -1
    return col.map((i) => (i >= 0 ? (v = i) : v))
  }), [al])
  if (last < 0) return <div className="grow"><Empty title="No steps">Neither run executed any code.</Empty></div>
  const next = al.changes.find((r) => r > row)
  const prev = al.changes.findLast((r) => r < row)
  const onKey = (e: KeyboardEvent) => {
    if ((e.target as Element).closest('input, select') || e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') seek(row + 1)
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') seek(row - 1)
    else if (e.key === 'Home') seek(0)
    else if (e.key === 'End') seek(last)
    else return
    e.preventDefault()
  }
  const half = (s: Side, i: number) => {
    const step = i < 0 ? undefined : s.run.steps[i]
    return (
      <span className="cmp-half">
        {step && <><span>{int(i + 1)}</span><span>{step.pc}</span><span className="ellipsis" style={{ paddingLeft: (step.depth - 1) * 10 }}><b className={`dbg-c-${opClass(step.op)}`}>{step.op}</b></span></>}
      </span>
    )
  }
  return (
    <div className="cmp-steps grow" tabIndex={0} onKeyDown={onKey} aria-label="Aligned steps. Arrow keys step both runs.">
      <Toolbar>
        <Button small icon="stepBack" aria-label="Step both back" title="Step back (↑)" disabled={row === 0} onClick={() => seek(row - 1)} />
        <Button small icon="stepFwd" aria-label="Step both forward" title="Step forward (↓)" disabled={row >= last} onClick={() => seek(row + 1)} />
        <Button small disabled={prev === undefined} onClick={() => seek(prev!)}>Previous difference</Button>
        <Button small disabled={next === undefined} onClick={() => seek(next!)}>Next difference</Button>
        <div className="dbg-scrub">
          <Slider aria-label="Row" value={row} min={0} max={last} onValue={seek} />
          <span className="mono nowrap">{int(row + 1)} / {int(last + 1)}</span>
        </div>
      </Toolbar>
      <div className="cmp-listhead"><span>A: step, pc, opcode</span><span /><span>B: step, pc, opcode</span></div>
      <VirtualList
        className="cmp-list" label="Both runs, aligned" count={last + 1} follow={row}
        row={(r) => (
          <button type="button" key={r} tabIndex={-1} className={cx('cmp-row', `d${al.kind[r]}`, r === row && 'on')} style={{ height: ROW }} aria-current={r === row} title={MEANING[al.kind[r]]} onClick={() => seek(r)}>
            {half(a, al.a[r])}<span className="cmp-mark">{MARK[al.kind[r]]}</span>{half(b, al.b[r])}
          </button>
        )}
      />
      <div className="cmp-panes">
        {([['A', a, al.a[row], waitA[row], al.b[row]], ['B', b, al.b[row], waitB[row], al.a[row]]] as const).map(([tag, s, here, wait, there]) => (
          <Pane key={tag} tag={tag} side={s} i={here >= 0 ? here : wait} waiting={here < 0} other={here >= 0 && there >= 0 ? (tag === 'A' ? b : a).run.steps[there].stack : undefined} />
        ))}
      </div>
    </div>
  )
}

function Pane({ tag, side, i, waiting, other }: { tag: string; side: Side; i: number; waiting: boolean; other?: Hex[] }) {
  const { run } = side
  const s = run.steps[i]
  if (!s) return <div className="cmp-pane"><div className="cmp-explain muted">{tag} has not run anything yet at this point.</div></div>
  const frame = run.frames[run.frameOf[i]]
  return (
    <LabelScope.Provider value={side.labels}>
      <section className="cmp-pane" aria-label={`State of ${tag}`}>
        <div className="cmp-explain">
          <span className="cmp-tag">{tag}</span> {waiting && <span className="muted">No counterpart here. {tag} waits at step {int(i + 1)}. </span>}
          <span>{explain(run.steps, i, (x) => shownName(side, x))}</span>
          <div className="muted ellipsis">In {frameName(side, frame)}</div>
        </div>
        <div className="cmp-stack"><StackView run={run} i={i} against={waiting ? undefined : other} /></div>
        <div className="cmp-src">
          <SourcePane
            {...sourceAt(run, i, (x) => contractAt(side, x.codeAddress), (c, pc) => isOwnCode(c, pc, side.builds), (c, pc) => isMapped(c, pc, side.builds))} builds={side.builds} texts={side.texts}
            missing={frame.creation?.why ?? `The code at ${shownName(side, s.codeAddress)} does not match any contract in this project or the labs.`}
          />
        </div>
      </section>
    </LabelScope.Provider>
  )
}

function Frames({ a, b, al, seek }: { a: Side; b: Side; al: Alignment; seek: (r: number) => void }) {
  const row = (n: number) => {
    const p: FramePair = al.frames[n]
    const x = p.a < 0 ? undefined : a.run.frames[p.a], y = p.b < 0 ? undefined : b.run.frames[p.b]
    const nx = x && frameName(a, x), ny = y && frameName(b, y)
    const gx = x && (p.a ? frameGas(a.run, x) : a.run.trace.gas), gy = y && (p.b ? frameGas(b.run, y) : b.run.trace.gas)
    const name = nx && ny && nx !== ny ? `${nx} → ${ny}` : (nx ?? ny)!
    return (
      <button type="button" key={n} className="cmp-frame" style={{ height: ROW }} onClick={() => seek(p.row)} title={`${name}\nShow where this call starts`}>
        <span className="ellipsis" style={{ paddingLeft: p.depth * 14 }}>
          <span className="dbg-type">{(x ?? y)!.type}</span> {name}
          {!y && <Badge tone="warning">Only in A</Badge>}
          {!x && <Badge tone="warning">Only in B</Badge>}
          {x && y && x.failed !== y.failed && <Badge tone="critical">{x.failed ? 'Reverted in A only' : 'Reverted in B only'}</Badge>}
          {x && y && x.failed && y.failed && <Badge tone="critical">Reverted</Badge>}
          {x && y && x.output !== undefined && y.output !== undefined && x.output !== y.output && <Badge>Returns differ</Badge>}
        </span>
        <span>{gx === undefined ? '—' : int(gx)}</span>
        <span>{gy === undefined ? '—' : int(gy)}</span>
        <span>{gx !== undefined && gy !== undefined ? (gx === gy ? '0' : delta(gx, gy)) : ''}</span>
      </button>
    )
  }
  return (
    <div className="grow fill">
      <div className="cmp-frame cmp-frames-head"><span>Call</span><span>Gas in A</span><span>Gas in B</span><span>Change</span></div>
      {al.frames.length ? <VirtualList className="grow" label="Call frames of both runs" count={al.frames.length} row={row} /> : <Empty title="No calls ran" />}
    </div>
  )
}

/** A run that reverted leaves nothing behind, which would otherwise look like it never wrote. */
function Reverted({ a, b }: { a: Side; b: Side }) {
  const who = [a.run.trace.failed && 'A', b.run.trace.failed && 'B'].filter(Boolean)
  return who.length ? <div className="pad"><div className="note">{who.join(' and ')} reverted, so nothing {who.length > 1 ? 'they' : 'it'} wrote or emitted survived.</div></div> : null
}

function Writes({ a, b, diff }: { a: Side; b: Side; diff: ReturnType<typeof diffWrites> }) {
  const seen = useMemo(() => [...preimages(a.run.steps), ...preimages(b.run.steps)], [a, b])
  const namers = new Map<string, (slot: Hex) => string | undefined>()
  const label = (s: Side, w: Write) => {
    const key = `${s.run.id}|${w.address}`
    if (!namers.has(key)) namers.set(key, slotNamer(layoutsOf(w.address, workedIn(s.run.frames), (x) => contractAt(s, x)), seen))
    return namers.get(key)!(w.slot)
  }
  const value = (w?: Write) => (w ? <code title={w.value}>{word(BigInt(w.value))}</code> : <span className="muted">not written</span>)
  if (!diff.length) return <div className="grow"><Reverted a={a} b={b} /><Empty title="No difference in storage writes">Both leave the same values in the same slots, or write nothing. Reverted writes are not counted.</Empty></div>
  return (
    <div className="grow">
      <Reverted a={a} b={b} />
      <table className="table cmp-table">
        <thead><tr><th>Account</th><th>Slot</th><th>A leaves</th><th>B leaves</th></tr></thead>
        <tbody>
          {diff.slice(0, 500).map((d, n) => {
            const [s, w] = d.a ? [a, d.a] : [b, d.b!]
            const name = label(s, w)
            return (
              <tr key={n}>
                <td>{shownName(s, w.address)}</td>
                <td title={w.slot}><code>{word(BigInt(w.slot))}</code>{w.transient && ' (transient)'}{name && <small>{name}</small>}</td>
                <td>{value(d.a)}</td>
                <td>{value(d.b)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {diff.length > 500 && <p className="pad muted">{int(diff.length - 500)} more not shown.</p>}
    </div>
  )
}

function Events({ a, b, diff }: { a: Side; b: Side; diff: ReturnType<typeof diffEvents> }) {
  const text = (s: Side, l: Log) => {
    const d = l.data === undefined ? undefined : decodeLog({ topics: l.topics, data: l.data }, known(s, l.address))
    return d ? `${d.name}(${d.args.map((x) => `${x.name}: ${x.value.length > 42 ? short(x.value) : x.value}`).join(', ')})` : l.topics[0] ? short(l.topics[0]) : 'anonymous event'
  }
  if (!diff.length) return <div className="grow"><Reverted a={a} b={b} /><Empty title="No events">Neither run emitted an event that survived.</Empty></div>
  return (
    <div className="grow">
      <Reverted a={a} b={b} />
      <table className="table cmp-table">
        <thead><tr><th>In</th><th>Contract</th><th>Event</th></tr></thead>
        <tbody>
          {diff.slice(0, 500).map((d, n) => {
            const [s, l] = d.a ? [a, d.a] : [b, d.b!]
            return (
              <tr key={n}>
                <td>{d.a && d.b ? <span className="muted">Both</span> : <Badge tone="warning">{d.a ? 'Only A' : 'Only B'}</Badge>}</td>
                <td>{shownName(s, l.address)}</td>
                <td><code>{text(s, l)}</code></td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {diff.length > 500 && <p className="pad muted">{int(diff.length - 500)} more not shown.</p>}
    </div>
  )
}
