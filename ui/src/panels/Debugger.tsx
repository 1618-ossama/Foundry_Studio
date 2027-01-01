import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { create } from 'zustand'
import { Code } from '../components/Code'
import { Badge, Button, Check, cx, Empty, ErrorBox, focusAfterDialog, Hash, NeedsNode, Select, Slider, Tabs, Toolbar } from '../components/ui'
import { LabelScope } from '../components/labels'
import { decodeCall } from '../lib/abi'
import { ensureNode } from '../lib/chain'
import { assemble, disassemble } from '../lib/evm'
import { errText, int } from '../lib/format'
import { opClass } from '../lib/opcodes'
import { holds } from '../lib/upgrades'
import { debug, get, openPanel, openTx, set, toast, useStore } from '../store'
import { asmLines, EXAMPLES } from './dbg-examples'
import { explain } from './dbg-explain'
import { GasView } from './dbg-gas'
import { before, codeLine, stepLine, stopAt, type How } from './dbg-lines'
import { ROW, VirtualList } from './dbg-list'
import { latestTransaction, load, type Run, type TestRun } from './dbg-load'
import type { Contract } from '../types'
import { addToCompare } from './cmp-state'
import { codeAt, sourceAt } from './dbg-creation'
import { useContracts } from './dbg-names'
import { Rerun } from './dbg-rerun'
import { isMapped, isOwnCode, loadLines, SourcePane, type Marks } from './dbg-source'
import { StackView, StateView } from './dbg-state'
import { CALLS, failureStep, word } from './dbg-trace'
import './Debugger.css'

async function playground() {
  await ensureNode()
  debug({ kind: 'code', asm: EXAMPLES[1].asm })
}
async function debugLatest() {
  await ensureNode()
  const hash = await latestTransaction()
  if (!hash) throw new Error('No transactions yet. Send one from the Contracts panel, or open the bytecode playground.')
  debug({ kind: 'tx', hash })
}

interface Summary { gas: number; steps: number; failed: boolean; reason?: string; returnValue: string }
const summary = (r: Run): Summary => ({ gas: r.trace.gas, steps: r.steps.length, failed: r.trace.failed, reason: r.reason, returnValue: r.trace.returnValue })
const signed = (n: number) => (n === 0 ? 'no change' : `${n > 0 ? '+' : '−'}${int(Math.abs(n))}`)
const outcome = (s: Summary) => (s.failed ? `reverted${s.reason ? ` (${s.reason})` : ''}` : 'succeeded')

export default function Debugger() {
  const target = useStore((s) => s.debugTarget)
  const running = useStore((s) => s.node.running)
  const url = useStore((s) => s.node.url)
  const [run, setRun] = useState<Run>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [baseline, setBaseline] = useState<Summary>()
  const [retry, setRetry] = useState(0)
  /** What the target runs on. Forge brings its own EVM, so tests do not care about the node. */
  const where = target?.kind === 'test' ? 'forge' : running ? url : null
  /** Set by the re-run form just before it changes the target. */
  const rerunning = useRef(false)
  const current = useRef<Run>(undefined)
  current.current = run

  useEffect(() => {
    // What was closed is not shown again while the next is loading.
    if (!target) setRun(undefined)
    // Without a node there is nothing to run on; stopping it must not start another.
    if (!target || !where) return
    let live = true
    const again = rerunning.current
    rerunning.current = false
    setError(undefined)
    setLoading(true)
    load(target).then(
      (r) => {
        if (!live) return
        setBaseline(again && current.current ? summary(current.current) : undefined)
        setRun(r)
        setLoading(false)
      },
      (e) => {
        if (!live) return
        // A failed re-run keeps the previous trace on screen.
        if (!again) setRun(undefined)
        setError(errText(e))
        setLoading(false)
      },
    )
    return () => void (live = false)
  }, [target, where, retry])

  if (!where && (!run || !target)) return <NeedsNode why="The debugger replays real execution traces from a node." onStart={ensureNode} />
  if (!target)
    return (
      <Empty icon="bug" title="Nothing to debug yet">
        <p>Step through a transaction by source line or by opcode, or write raw bytecode and watch it run.</p>
        <div className="row">
          <Button kind="primary" icon="bug" onClick={debugLatest}>Debug latest transaction</Button>
          <Button icon="code" onClick={playground}>Open bytecode playground</Button>
        </div>
      </Empty>
    )
  if (!run)
    return error ? (
      <div className="pad">
        <ErrorBox error={error} />
        <div className="row">
          <Button icon="refresh" onClick={() => setRetry(retry + 1)}>Try again</Button>
          <Button onClick={debugLatest}>Debug latest transaction</Button>
          <Button onClick={playground}>Open bytecode playground</Button>
          <Button kind="ghost" onClick={() => set({ debugTarget: null })}>Close</Button>
        </div>
      </div>
    ) : <Empty title="Tracing…">{target.kind === 'test' ? 'Running the test again with every step recorded.' : 'Running the EVM with step tracing.'}</Empty>

  return (
    <LabelScope.Provider value={run.test?.labels ?? null}>
      <Session key={run.id} run={run} error={error} loading={loading} baseline={baseline} onRerun={() => (rerunning.current = true)} />
    </LabelScope.Provider>
  )
}

type Mode = 'lines' | 'opcodes'
/** Kept while the app runs. Breakpoints are lines, by the project's folder and the file's path. */
const useSettings = create<{ mode: Mode; libraries: boolean; points: Record<string, number[]> }>(() => ({ mode: 'lines', libraries: false, points: {} }))
const pointKey = (path: string) => `${get().project?.root ?? ''}\n${path}`

/** The source lines of a run, once its contracts are known and their files read; null if it has none. */
function useLines(run: Run, names: ReturnType<typeof useContracts>) {
  // Assembly from the playground is stepped by opcode.
  const none = run.target.kind === 'code' || !run.steps.length
  const [found, setFound] = useState<Awaited<ReturnType<typeof loadLines>> | null>()
  const live = useStore((s) => s.builds)
  const builds = run.test?.builds ?? live
  useEffect(() => {
    if (none || !names.known) return
    let current = true
    const codeOf = (n: number) => { const f = run.frames[n]; return f.creation ? f.creation.code : names.contract(f.codeAddress) }
    void loadLines(run, codeOf, builds).then((l) => l.lines.all.stops.length ? l : null, () => null).then((l) => current && setFound(l))
    return () => void (current = false)
  }, [run, names.known, builds])
  return none ? null : found
}

/** Is someone writing? Then the focus is theirs. */
const typing = (e: Element | null) => !!e?.closest('input:not([type=range], [type=checkbox]), textarea, select, [contenteditable=true], .monaco-editor, .xterm')

const NEW_ACCOUNT = holds('state')!.account
const SPEEDS = [2, 10, 50, 500]
const JUMPS = [
  { id: 'write', label: 'Storage write', test: (op: string) => op === 'SSTORE' || op === 'TSTORE' },
  { id: 'call', label: 'Call', test: (op: string) => CALLS.test(op) },
  { id: 'log', label: 'Log', test: (op: string) => /^LOG\d/.test(op) },
  { id: 'jump', label: 'Jump', test: (op: string) => op === 'JUMP' || op === 'JUMPI' },
]

function Session({ run, error, loading, baseline, onRerun }: { run: Run; error?: string; loading: boolean; baseline?: Summary; onRerun: () => void }) {
  // A failed test opens where it failed; its contracts are known from the start. So does the end of a
  // long transaction, where they are not yet.
  const [i, setI] = useState(() => openedAt(run) ?? (run.trace.failed && run.steps.length && (run.test || run.trace.skipped) ? failureStep(run, (s) => !run.test || own(run, s, (x) => run.test!.contracts[x.codeAddress ?? ''])) : 0))
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(10)
  const [kind, setKind] = useState('write')
  const rerunRef = useRef<HTMLDivElement>(null)
  const last = run.steps.length - 1
  const moved = useRef(false)
  const seek = useCallback((n: number) => { moved.current = true; setI(Math.min(last, Math.max(0, n))) }, [last])

  useEffect(() => {
    if (!playing) return
    const every = Math.max(50, 1000 / speed)
    const t = setInterval(() => setI((n) => Math.min(last, n + Math.round((speed * every) / 1000))), every)
    return () => clearInterval(t)
  }, [playing, speed, last])
  useEffect(() => { if (i >= last) setPlaying(false) }, [i, last])
  const play = () => {
    moved.current = true
    if (!playing && i >= last) setI(0)
    setPlaying(!playing)
  }

  const find = (pred: (k: number) => boolean, dir: 1 | -1) => {
    for (let k = i + dir; k >= 0 && k <= last; k += dir) if (pred(k)) return k
    return -1
  }
  const depth = run.steps[i]?.depth

  const frameAddresses = useMemo(() => run.frames.flatMap((f) => [f.codeAddress, f.storageAddress]), [run])
  const addresses = useMemo(() => [...frameAddresses, ...run.steps.filter((s) => CALLS.test(s.op) && !s.op.startsWith('CREATE')).slice(0, 200).map((s) => `0x${BigInt(s.stack.at(-2) ?? 0).toString(16).padStart(40, '0').slice(-40)}` as const)], [run])
  const names = useContracts(addresses, run.test)

  const settings = useSettings()
  const source = useLines(run, names)
  const lines = source?.lines
  const wanted = settings.mode === 'lines' && source !== null
  const byLine = wanted && !!lines
  // A project that is itself a library has no lines outside it.
  const stops = lines && (settings.libraries || !lines.own.stops.length ? lines.all : lines.own)
  /** In a call, its first line; without one, its first step. */
  const lineIn = (n: number) => {
    const f = run.frameOf[n]
    if (!byLine || stops!.at[n]) return n
    for (let k = before(stops!.stops, n); k < stops!.stops.length && stops!.stops[k] <= run.frames[f].end; k++) if (run.frameOf[stops!.stops[k]] === f) return stops!.stops[k]
    return n
  }
  useEffect(() => {
    // A failure is shown where it is, and nobody is moved who has gone somewhere.
    if (!byLine || moved.current || !stops || (i && openedAt(run) !== i)) return
    const n = lineIn(i)
    setI(n === i && !stops.at[i] ? stops.stops[before(stops.stops, i)] ?? i : n)
  }, [stops, byLine])

  const go = (how: How, dir: 1 | -1) => {
    // The lines are being looked up.
    if (wanted && !byLine) return
    if (byLine) {
      const n = stepLine(stops!, run, i, how, dir)
      return seek(n >= 0 ? n : dir > 0 ? last : 0)
    }
    const k = how === 'into' ? i + dir : find((n) => (how === 'over' ? run.steps[n].depth <= depth : run.steps[n].depth < depth), dir)
    seek(k >= 0 ? k : dir > 0 ? last : 0)
  }
  /** Places in this run with a breakpoint. */
  const points = useMemo(() => {
    const out = new Set<number>()
    lines?.places.forEach((p, n) => { if (n && settings.points[pointKey(p.path)]?.includes(p.line)) out.add(n) })
    return out
  }, [lines, settings.points])
  const reached = useMemo(() => new Set(Array.from(lines?.all.stops ?? [], (n) => { const p = lines!.places[lines!.all.at[n]]; return `${p.line}:${p.path}` })), [lines])
  const failure = () => {
    const mine = (s: Run['steps'][number]) => own(run, s, (x) => names.contract(x.codeAddress))
    const n = failureStep(run, mine)
    if (run.target.kind !== 'test' || !run.target.open) return n
    // The app's own test is what fails. Before that comes the property, or the call, that made it fail.
    const k = run.steps.findLastIndex((s, k) => k <= n && mine(s))
    return k < 0 ? n : k
  }
  const proceed = (dir: 1 | -1) => {
    const n = lines ? stopAt(lines.all, i, points, dir) : -1
    if (n >= 0) return seek(n)
    const failed = dir > 0 && run.trace.failed ? failure() : -1
    const end = dir < 0 ? stops?.stops[0] ?? 0 : failed > i ? failed : last
    toast('info', `No breakpoint ${dir > 0 ? 'ahead' : 'before this'}: this is ${dir < 0 ? 'the first line' : end === failed ? 'where the run failed' : 'the end of the run'}.`)
    seek(end)
  }
  /** What was pressed in the source may be gone with the next step, and the keys with it. */
  const box = useRef<HTMLDivElement>(null)
  const refocus = () => box.current?.focus({ preventScroll: true })
  /**
   * By line, the step whose line is on screen: also at the end of a call, where the optimizer may have
   * merged functions, the last one that ran.
   */
  const seen = useMemo(() => {
    if (!byLine || lines!.all.at[i]) return i
    for (let k = i; k >= run.frames[run.frameOf[i]].start; k--) if (stops!.at[k] && run.frameOf[k] === run.frameOf[i]) return k
    return i
  }, [byLine, stops, i])
  /** Where variables are read: the last step that belongs to a line. Between lines, such as at the end of a function, their places on the stack hold other things. */
  const valued = useMemo(() => {
    if (!lines) return i
    for (let k = i; k >= run.frames[run.frameOf[i]].start; k--) if (lines.all.at[k] && run.frameOf[k] === run.frameOf[i]) return k
    return i
  }, [lines, i])
  const marks: Marks | undefined = lines && {
    at: byLine && lines.all.at[seen] ? lines.places[lines.all.at[seen]] : undefined,
    count: Object.entries(settings.points).reduce((n, [key, l]) => n + (key.startsWith(pointKey('')) ? l.length : 0), 0),
    clear: () => (refocus(), useSettings.setState((s) => ({ points: Object.fromEntries(Object.entries(s.points).filter(([key]) => !key.startsWith(pointKey('')))) }))),
    point: (path, line) => (settings.points[pointKey(path)]?.includes(line) ? reached.has(`${line}:${path}`) : undefined),
    press: (path, line, run) => {
      refocus()
      const key = pointKey(path), had = settings.points[key] ?? []
      if (!run && had.includes(line)) return useSettings.setState((s) => ({ points: { ...s.points, [key]: had.filter((l) => l !== line) } }))
      const n = codeLine(lines, path, line)
      if (n === undefined) return toast('info', `There is no code at line ${line} or after it.`)
      if (!run) return useSettings.setState((s) => ({ points: { ...s.points, [key]: [...new Set([...had, n])] } }))
      const place = new Set([lines.places.findIndex((p) => p.path === path && p.line === n)])
      const ahead = stopAt(lines.all, i, place, 1), to = ahead >= 0 ? ahead : stopAt(lines.all, i, place, -1)
      if (to >= 0) seek(to)
      else if (lines.all.at[i] === [...place][0]) toast('info', `The run is at line ${n} now, and is there only once.`)
      else toast('info', `This run does not get to line ${n}.`)
    },
  }
  const jump = (dir: 1 | -1) => {
    const j = JUMPS.find((x) => x.id === kind)!
    const k = find((n) => j.test(run.steps[n].op), dir)
    if (k < 0) toast('info', `No ${dir > 0 ? 'later' : 'earlier'} ${j.label.toLowerCase()} in this trace.`)
    else seek(k)
  }

  const onKey = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement
    // Shift+F10 is the context menu's.
    if (/^F(8|10|11)$/.test(e.key) && !e.altKey && !e.metaKey && (!e.shiftKey || e.key === 'F11')) {
      const dir = e.ctrlKey ? -1 : 1
      if (e.key === 'F8') proceed(dir)
      else go(e.key === 'F10' ? 'over' : e.shiftKey ? 'out' : 'into', dir)
      return e.preventDefault()
    }
    if (el.closest('input, textarea, select') || (e.key === ' ' && el.closest('button'))) return
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') wanted || e.shiftKey ? go('over', 1) : seek(i + 1)
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') wanted || e.shiftKey ? go('over', -1) : seek(i - 1)
    else if (e.key === ' ') play()
    else if (e.key === 'Home') seek(0)
    else if (e.key === 'End') seek(last)
    else return
    e.preventDefault()
  }

  // The keys work at once, unless someone went on writing, or opened a dialog, while the trace was loading.
  useEffect(() => { if (!typing(document.activeElement) && box.current) focusAfterDialog(box.current) }, [])

  const now = summary(run)
  const others = (
    <>
      {run.target.kind !== 'code' && <Button small kind="ghost" onClick={playground}>Playground</Button>}
      <Button small kind="ghost" onClick={debugLatest}>Latest transaction</Button>
    </>
  )
  const head = (
    <div className="dbg-summary">
      <span className="dbg-outcome">{run.trace.failed ? <Badge tone="critical">Reverted</Badge> : <Badge tone="good">Succeeded</Badge>}{run.reason && <span className="bad"> {run.reason}</span>}</span>
      {run.doubt && <span title={run.doubt}><Badge tone="warning">This node cannot repeat the original exactly</Badge></span>}
      <span>{run.target.kind === 'tx' ? <button type="button" className="dbg-link" onClick={() => openTx((run.target as { hash: `0x${string}` }).hash)} title="Open transaction">Transaction {run.target.hash.slice(0, 10)}…</button> : run.target.kind === 'code' ? 'Bytecode playground' : run.test ? <button type="button" className="dbg-link" onClick={() => openPanel('tests')} title="Back to the test results">{run.test.name}</button> : 'Simulated call'}</span>
      {run.target.kind === 'test' && !!run.target.opts.plain && <span title="Gas and opcodes are not those of your settings"><Badge tone="warning">Without the optimizer</Badge></span>}
      {run.test && run.test.phases.length > 1 && <div className="dbg-phase"><Phases test={run.test} /></div>}
      {run.to && run.target.kind !== 'code' && !run.test && <span>to <Hash value={run.to} /></span>}
      <span className="muted">{int(run.trace.gas)} gas{run.forState > 0 && `, ${int(run.forState)} of it for new state`} · {int(run.steps.length)} steps</span>
      <Shown run={run} />
      {!run.trace.failed && run.trace.returnValue !== '0x' && run.to && <span className="muted ellipsis dbg-return" title={run.trace.returnValue}>returns {run.trace.returnValue.length <= 66 ? word(BigInt(run.trace.returnValue)) : `${(run.trace.returnValue.length - 2) / 2} bytes`}</span>}
      <span className="spacer" />
      <Button small kind="ghost" title="Put this run side by side with another" onClick={() => addToCompare(run)}>Compare</Button>
      {!run.test && <span className="dbg-others">{others}</span>}
    </div>
  )
  const delta = baseline && (
    <div className="dbg-delta" role="status">
      <strong>Compared with the previous run</strong>
      <span>Gas {int(baseline.gas)} → {int(now.gas)} ({signed(now.gas - baseline.gas)})</span>
      <span>Steps {int(baseline.steps)} → {int(now.steps)} ({signed(now.steps - baseline.steps)})</span>
      <span>Outcome {outcome(baseline) === outcome(now) ? `${outcome(now)}, unchanged` : `${outcome(baseline)} → ${outcome(now)}`}</span>
      {baseline.returnValue !== now.returnValue && <span>Return data changed</span>}
    </div>
  )
  const again = () => { onRerun(); debug({ ...run.target }) }
  const form = <div ref={rerunRef}>{run.test ? (
    <section className="section">
      <header><h3>Change the code and run again</h3></header>
      <p className="muted">Edit the test or a contract and save it. The new run is compared with this one.</p>
      <div className="row"><Button kind="primary" icon="play" disabled={loading} onClick={again}>Run again</Button></div>
    </section>
  ) : <Rerun run={run} onRun={onRerun} />}</div>
  const banner = (
    <>
      {error && <div className="dbg-banner"><ErrorBox error={`Re-run failed: ${error}`} /></div>}
      {loading && <div className="dbg-banner muted">Tracing…</div>}
    </>
  )

  if (!run.steps.length)
    return (
      <div className="dbg fill">
        {head}{banner}
        <div className="grow pad">
          {delta}
          <div className="note">
            {run.calleeHasCode
              ? 'The node returned no execution steps although the recipient has code. It was started without step tracing: restart Anvil from this app (or start it with --steps-tracing) and try again.'
              : run.to
                ? `No opcodes ran: the recipient has no code, so this is a plain transfer (or a call to a precompile). The EVM only moved ${run.value} wei and charged ${int(run.trace.gas)} gas.${run.input === '0x' && run.trace.gas > NEW_ACCOUNT ? ` ${int(NEW_ACCOUNT)} of it pays for the account, which did not exist before.` : ''}`
                : 'No opcodes ran: the init code is empty.'}
          </div>
          {form}
        </div>
      </div>
    )

  // By line, the source comes first, and opcodes and stack are one tab away. The opcode itself matters where it fails.
  const byOpcode = !wanted || !!run.steps[i].error
  const code = <div key="code" className="dbg-src"><Source run={run} i={seen} stale={seen !== i} names={names} texts={source?.texts} marks={marks} /></div>
  const state = (
    <div key="state" className="dbg-state">
      {!wanted && <StackView run={run} i={i} />}
      <StateView run={run} i={i} valued={valued} names={names} texts={source?.texts} seek={(n) => seek(lineIn(n))} stack={wanted} />
    </div>
  )
  return (
    <div ref={box} className="dbg fill" tabIndex={0} onKeyDown={onKey} aria-label={wanted ? 'EVM debugger. Arrow keys go from line to line.' : 'EVM debugger. Arrow keys step, space plays.'}>
      {head}
      <Toolbar>
        {source !== null && <Tabs value={settings.mode} onValue={(mode) => { setPlaying(false); useSettings.setState({ mode }) }} tabs={[{ id: 'lines', label: 'Lines' }, { id: 'opcodes', label: 'Opcodes' }]} />}
        {wanted ? <LineControls go={go} proceed={proceed} /> : <>
        <Button small icon="stepBack" aria-label="Step back" title="Step back (←)" disabled={i === 0} onClick={() => seek(i - 1)} />
        <Button small icon={playing ? 'pause' : 'play'} aria-label={playing ? 'Pause' : 'Play'} title="Play / pause (space)" onClick={play} />
        <Button small icon="stepFwd" aria-label="Step forward" title="Step forward (→)" disabled={i >= last} onClick={() => seek(i + 1)} />
        <Button small icon="stepOver" title="Run a call to completion (Shift →, F10)" disabled={i >= last} onClick={() => go('over', 1)}>Step over</Button>
        <Button small title="Run until this frame returns (Shift F11)" disabled={depth <= 1 || i >= last} onClick={() => go('out', 1)}>Step out</Button>
        <div className="dbg-speed"><Select aria-label="Playback speed" value={String(speed)} onValue={(v) => setSpeed(Number(v))} options={SPEEDS.map((s) => ({ value: String(s), label: `${s}/s` }))} /></div>
        <span className="dbg-jump">
          <Button small icon="stepBack" aria-label="Previous match" title="Previous" onClick={() => jump(-1)} />
          <Select aria-label="Jump to" value={kind} onValue={setKind} options={JUMPS.map((j) => ({ value: j.id, label: j.label }))} />
          <Button small icon="stepFwd" aria-label="Next match" title="Next" onClick={() => jump(1)} />
        </span>
        </>}
        {byLine && lines.all.stops.length > lines.own.stops.length && lines.own.stops.length > 0 && <Check checked={settings.libraries} onValue={(libraries) => useSettings.setState({ libraries })}>Libraries too</Check>}
        {run.trace.failed && <Button small icon="cross" title="The last step of your own code before the revert" onClick={() => seek(failure())}>Go to failure</Button>}
        <Button small kind="ghost" icon="edit" onClick={() => rerunRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>{run.test ? 'Run again' : 'Edit and re-run'}</Button>
        <div className="dbg-scrub">
          <Slider aria-label="Step" value={i} min={0} max={last} onValue={seek} />
          <span className="mono nowrap">{int(i + 1)} / {int(run.steps.length)}</span>
        </div>
      </Toolbar>
      <div className={cx('dbg-explain', !byOpcode && 'visually-hidden')} aria-live={playing ? 'off' : 'polite'}>{byOpcode ? explain(run.steps, i, names.name) : marks?.at && `Line ${marks.at.line}: ${marks.at.text}`}</div>
      {banner}
      <div className="grow dbg-scroll">
        {delta}
        <div className={cx('dbg-main', wanted && 'by-line')}>{wanted ? [code, state] : [<Ops key="ops" run={run} i={i} seek={seek} />, state, code]}</div>
        <div className="dbg-below">
          <GasView run={run} i={i} seek={seek} />
          {form}
          <section className={cx('section dbg-others-below', run.test && 'always')}><header><h3>Something else to debug</h3></header><div className="row">{others}</div></section>
        </div>
      </div>
    </div>
  )
}

/** Each way to go on by line, with the same backwards. */
function LineControls({ go, proceed }: { go: (how: How, dir: 1 | -1) => void; proceed: (dir: 1 | -1) => void }) {
  const pair = (label: string, back: string, title: string, keys: string, act: (dir: 1 | -1) => void) => (
    <span className="dbg-pair">
      <Button small icon="stepBack" aria-label={back} title={`${back} (Ctrl ${keys})`} onClick={() => act(-1)} />
      <Button small title={`${title} (${keys})`} onClick={() => act(1)}>{label}</Button>
    </span>
  )
  return (
    <>
      {pair('Next line', 'Previous line', 'To the next line, past the calls in this one', 'F10', (d) => go('over', d))}
      {pair('Into', 'Back into', 'To the next line, also in a function that is called', 'F11', (d) => go('into', d))}
      {pair('Out', 'Back out', 'To where this function was called', 'Shift F11', (d) => go('out', d))}
      {pair('Continue', 'Continue back', 'To the next breakpoint, or else to the failure or the end', 'F8', proceed)}
    </>
  )
}

/** Where the target asks to open, if it does. */
function openedAt(run: Run): number | undefined {
  const { target, test } = run
  if (target.kind !== 'test' || !target.open || !test) return
  const calls = run.frames.filter((f) => {
    const c = f.parent === 0 && !f.type.startsWith('CREATE') ? test.contracts[f.codeAddress ?? ''] : undefined
    return c && `${c.source}:${c.name}` === target.open!.contract
  })
  return calls.at(-1 - target.open.skip)?.start
}

/** Which part of a trace too long to show whole is on screen. */
function Shown({ run }: { run: Run }) {
  const { truncated, skipped, memory, endError } = run.trace
  const { target } = run
  if (!truncated && !skipped) return memory ? null : <span className="muted">Too large to record memory</span>
  const calls = run.steps.some((s) => s.entered !== undefined)
  return (
    <>
      <Badge tone="warning">
        {truncated ? <>Too long: only the first {int(run.steps.length)} steps are shown{endError && <span title={endError}>; the end could not be read</span>}</>
          : <>Too long: only {calls ? 'the end and the calls that led to it are' : 'the end is'} shown; {int(skipped!)} steps are left out</>}
      </Badge>
      {target.kind === 'tx' && !run.trace.failed && !endError && <Button small onClick={() => debug({ ...target, end: !target.end })}>{truncated ? 'Show the end' : 'Show the start'}</Button>}
    </>
  )
}

const own = (run: Run, s: Run['steps'][number], deployed: (s: Run['steps'][number]) => Contract | undefined) => {
  const c = codeAt(run, s, deployed)
  return !!c && isOwnCode(c, s.pc, run.test?.builds)
}

function Phases({ test: t }: { test: TestRun }) {
  const target = useStore((s) => s.debugTarget)
  const label = (p: TestRun['phases'][number], n: number) => {
    const c = t.contracts[p.to.toLowerCase()]
    const d = c && decodeCall(p.input, [c])
    const args = d?.args.map((a) => a.value).join(', ') ?? ''
    return `${n + 1}. ${c?.name ?? 'unknown'}.${d?.name ?? p.input.slice(0, 10)}(${args.length > 40 ? `${args.slice(0, 40)}…` : args})${p.failed ? ', reverted' : ''}`
  }
  return (
    <Select aria-label="Call of this test" value={String(t.phase)} options={t.phases.map((p, n) => ({ value: String(n), label: label(p, n) }))}
      onValue={(v) => target?.kind === 'test' && debug({ ...target, phase: Number(v), opts: { ...target.opts, fuzzSeed: t.fuzzSeed ?? target.opts.fuzzSeed } })} />
  )
}

/** The trace itself. Immediates come from the code of the frame where it is known. */
function Ops({ run, i, seek }: { run: Run; i: number; seek: (i: number) => void }) {
    return (
    <div className="dbg-ops fill">
      <div className="dbg-op dbg-op-head"><span>pc</span><span>Opcode</span><span className="right">Gas</span></div>
      <VirtualList
        className="grow" label="Executed instructions" count={run.steps.length} follow={i}
        row={(n) => {
          const s = run.steps[n]
          const imm = s.items ? s.items.join(' ') : s.op.startsWith('PUSH') && s.op !== 'PUSH0' ? immediate(run, n) : undefined
          return (
            <button type="button" key={n} tabIndex={-1} className={cx('dbg-op', n === i && 'on', s.error && 'err', !!s.gap && 'after-gap')} style={{ height: ROW }} aria-current={n === i} onClick={() => seek(n)} title={`${s.gap ? `${int(s.gap)} steps are left out before this one. ` : ''}Step ${n + 1}, depth ${s.depth}${s.error ? `: ${s.error}` : ''}${s.stateGas ? `. ${int(s.stateGas)} of its gas is for new state` : ''}`}>
              <span className="dbg-pc">{s.pc}</span>
              <span className="ellipsis" style={{ paddingLeft: (s.depth - 1) * 12 }}>
                <b className={`dbg-c-${opClass(s.op)}`}>{s.op}</b>{imm !== undefined && <em>{imm}</em>}
              </span>
              <span className="right">{int(s.selfGas)}</span>
            </button>
          )
        }}
      />
    </div>
  )
}

/** A PUSH's immediate is whatever it left on the stack. */
function immediate(run: Run, n: number) {
  const next = run.steps[n + 1]
  return next && next.depth === run.steps[n].depth && next.stack.length ? word(BigInt(next.stack[next.stack.length - 1])) : undefined
}

function Source({ run, i, stale, names, texts, marks }: { run: Run; i: number; /** `i` is the last step with a line, and not the one looked at. */ stale: boolean; names: ReturnType<typeof useContracts>; texts?: Record<string, string>; marks?: Marks }) {
  const s = run.steps[i]
  const frame = run.frames[run.frameOf[i]]
  const asm = run.target.kind === 'code' && frame.id === 0 ? run.target.asm : undefined
  const lines = useMemo(() => {
    if (asm === undefined) return
    const at = asmLines(asm)
    return new Map(disassemble(assemble(asm)).map((ins) => [ins.pc, at[ins.index]]))
  }, [asm])
  if (asm !== undefined) {
    const line = lines?.get(s.pc)
    return (
      <div className="dbg-source fill">
        <div className="dbg-source-head"><span className="ellipsis">Assembly{line ? ` · line ${line}` : ''}</span></div>
        <div className="grow"><Code source={asm} active={line ? { start: line, end: line } : undefined} /></div>
      </div>
    )
  }
  const at = sourceAt(run, i, (x) => names.contract(x.codeAddress), (c, pc) => isOwnCode(c, pc, run.test?.builds), (c, pc) => isMapped(c, pc, run.test?.builds))
  return (
    <SourcePane
      {...at}
      stale={stale || at.stale}
      builds={run.test?.builds}
      texts={texts}
      marks={marks}
      missing={frame.creation?.why ?? `The code at ${names.name(s.codeAddress)} does not match any contract in this project or the labs.`}
    />
  )
}
