import { useEffect, useMemo, useState } from 'react'
import { keccak256, toHex } from 'viem'
import { Meter, useWidth } from '../components/charts'
import { Code } from '../components/Code'
import { Badge, Button, Check, cx, Empty, ErrorBox, Field, Select, Split, Stat, Stats } from '../components/ui'
import { int } from '../lib/format'
import { call } from '../backend'
import { build, guard, openFile, useStore } from '../store'
import { compare, touched } from './audit-changes'
import { useVersions } from './audit-parts'
import { useAudit } from './audit-state'
import { advice, byLine, change, identity, scoreWithout, within } from './mutation-model'
import { saveReport } from './report'
import { mutationReport } from './report-model'
import { cancelAnalysis, mutate, useTests, type Mutation, type Survivor } from './tests-state'

export function MutationView() {
  const project = useStore((s) => s.project!)
  const contracts = useStore((s) => s.contracts)
  const building = useStore((s) => s.building)
  const m = useTests((s) => s.mutation)
  const stopping = useTests((s) => s.stopping)
  const testing = useTests((s) => !!s.running || !!s.sweep?.running || !!s.symbolic?.running || s.campaigning)
  const files = [...new Set(contracts.filter((c) => !c.test && c.kind !== 'interface' && c.source.startsWith(`${project.src}/`)).map((c) => c.source))].sort()
  const [picked, setPicked] = useState<string>()
  const wanted = useTests((s) => s.toMutate), solar = useTests((s) => s.solar)
  const file = files.find((f) => f === (picked ?? wanted ?? m?.file)) ?? files[0]
  const [fast, setFast] = useState(false)
  useEffect(() => void call<{ solar: boolean }>('toolchain.status').then((t) => setFast(t.solar), () => {}), [])
  // What another panel asked for counts until something is chosen here.
  useEffect(() => { if (wanted) setPicked(undefined) }, [wanted])
  useVersions()
  const kept = useAudit((s) => s.kept), texts = useAudit((s) => s.texts)
  const [all, setAll] = useState(false)
  const changed = useMemo(() => (kept && texts && m?.result ? touched(compare(kept.files, { ...texts, [m.file]: m.source! }), m.file) : undefined), [kept, texts, m])
  const part = useMemo(() => (changed && m?.result ? within(m.result, changed) : undefined), [changed, m])
  const limited = !!part && !all
  // Held here, not by the report: every run makes a new one, which would at first count marked changes as missed.
  const { marks, toggle } = useMarks()

  if (!file) return (
    <Empty icon="beaker" title="No contracts to mutate">
      <p>Mutation testing changes the contracts in <span className="mono">{project.src}/</span>. Build the project so they are known.</p>
      <Button kind="primary" icon="layers" disabled={building} onClick={async () => void (await build())}>Build</Button>
    </Empty>
  )
  return (
    <div className="fill">
      <div className="pad mut-form">
        <div className="row end">
          <div className="tests-grow"><Field label="Contract file"><Select value={file} onValue={(f) => { setPicked(f); useTests.setState({ toMutate: null }) }} disabled={m?.running} options={files} /></Field></div>
          {m?.running
            ? <Button icon="stop" disabled={stopping} onClick={() => cancelAnalysis('--mutate')}>{stopping ? 'Stopping…' : 'Stop'}</Button>
            : <Button kind="primary" icon="play" disabled={testing} onClick={() => void mutate(file, fast && solar)}>Test the tests</Button>}
        </div>
        <div className="row">
          {fast && <Check checked={solar} onValue={(solar) => useTests.setState({ solar })}>Compile with Solar: fast, and experimental</Check>}
          {part && <Check checked={limited} onValue={(on) => setAll(!on)}>Only what has changed since {kept!.label || 'the version the audit keeps'}</Check>}
          {m?.result && m.solar && <span className="row"><span className="muted">This is what Solar says.</span><Button small disabled={testing || m.running} onClick={() => void mutate(m.file)}>Check with the project’s compiler</Button></span>}
        </div>
        {!m?.result && <p className="muted mut-intro">Changes the contract in small ways, one at a time, and runs your tests against each change. A change that no test notices is a bug your tests would miss. Your files are not touched, but every CPU core is busy meanwhile.</p>}
        {m?.running && <div className="row muted" role="status"><span className="spinner" />Compiling and testing variants of {m.file}…</div>}
        {m?.error && <ErrorBox error={m.error.message} detail={m.error.detail} />}
      </div>
      {m?.result && marks && <Report key={m.file} m={limited ? { ...m, result: part, since: kept!.label } : m} marks={marks} toggle={toggle} />}
    </div>
  )
}

const tone = (score: number) => (score >= 90 ? 'good' : score >= 60 ? 'warning' : 'critical')

/** The survivors that the user has marked as equivalent, by `identity`. Kept in the app, for this project. */
function useMarks() {
  const root = useStore((s) => s.project!.root)
  /** Missing until they are read. */
  const [marks, setMarks] = useState<string[]>()
  const key = `equivalent-${keccak256(toHex(root)).slice(2, 34)}`
  useEffect(() => {
    let live = true
    setMarks(undefined)
    void guard(async () => {
      // Marks that cannot be read must not keep the result from being shown.
      const kept = await call<string[] | null>('store.get', { key }).catch((e) => { if (live) setMarks([]); throw e })
      if (live) setMarks(kept ?? [])
    })
    return () => void (live = false)
  }, [key])
  const toggle = (id: string) => guard(async () => {
    if (!marks) return
    const next = marks.includes(id) ? marks.filter((x) => x !== id) : [...marks, id]
    await call('store.set', { key, value: next })
    setMarks(next)
  })
  return { marks, toggle }
}

function Report({ m, marks, toggle }: { m: Mutation; marks: string[]; toggle: (id: string) => void }) {
  const { summary: n, survivors: all, lines } = m.result!
  const ids = useMemo(() => new Map(all.map((s) => [s, identity(m.source!, s)])), [all, m.source])
  const equal = all.filter((s) => marks.includes(ids.get(s)!))
  const survivors = all.filter((s) => !equal.includes(s))
  const score = scoreWithout(n, equal.length)
  const [ref, width] = useWidth()
  const [picked, setPicked] = useState<Survivor>()
  const current = picked && all.includes(picked) ? picked : survivors[0]
  const other = [n.timed_out && `${int(n.timed_out)} timed out`, n.invalid && `${int(n.invalid)} did not compile`, n.skipped && `${int(n.skipped)} skipped`].filter(Boolean).join(', ')
  const narrow = width < 760
  if (!n.total) return <Empty icon="beaker" title="Nothing to change">Forge found no expression in {m.file} that it knows how to mutate.</Empty>
  return (
    <div className="fill mut-report" ref={ref}>
      <div className="mut-summary">
        <Stats>
          <Stat label="Caught by your tests" value={`${n.mutation_score.toFixed(0)}%`} sub={`${int(n.killed)} of ${int(n.total)} changes`} />
          {equal.length > 0 && <Stat label="Without the equivalent" value={`${score.toFixed(0)}%`} sub={`${int(equal.length)} marked by you`} />}
          <Stat label="Missed" value={<b className={cx(survivors.length > 0 && 'bad')}>{int(n.survived - equal.length)}</b>} sub={other || undefined} />
          <Stat label="Duration" value={`${n.duration_secs.toFixed(1)} s`} sub={m.filtered ? 'filtered tests only' : 'all tests'} />
        </Stats>
        <Meter value={score / 100} tone={tone(score)} label="Share of changes caught" />
        <Button small icon="save" title="Save this result in reports/" onClick={() => void saveReport('mutation', mutationReport(m, equal), [useTests.getState().form.forkUrl])}>Save…</Button>
      </div>
      <div className="grow">
        <Split key={String(narrow)} vertical={narrow} size={narrow ? 42 : 40}>
          {all.length ? <Survivors survivors={survivors} equal={equal} current={current} onPick={setPicked} /> : <Empty icon="check" title="Every change was caught">Your tests notice every small change forge could make to this file.</Empty>}
          <Annotated file={m.file} source={m.source!} lines={lines?.filter((l) => l.file === m.file) ?? null} survivors={survivors} current={current} onPick={setPicked} equal={!!current && equal.includes(current)} onMark={() => void toggle(ids.get(current!)!)} />
        </Split>
      </div>
    </div>
  )
}

function Diff({ original, mutant }: { original: string; mutant: string }) {
  const c = change(original, mutant)
  const row = (sign: string, changed: string, kind: string) => (
    <div className={cx('mut-line', kind)}><span aria-hidden>{sign}</span><code>{c.before}{changed && <b>{changed}</b>}{c.after}{!c.before && !changed && !c.after && <i>nothing</i>}</code></div>
  )
  return <div className="mut-diff" role="group" aria-label={`${original} became ${mutant || 'nothing'}`}>{row('−', c.from, 'old')}{row('+', c.to, 'new')}</div>
}

function Survivors({ survivors, equal, current, onPick }: { survivors: Survivor[]; equal: Survivor[]; current?: Survivor; onPick: (s: Survivor) => void }) {
  const groups = (list: Survivor[], word: string) => byLine(list).map((g) => (
        <section key={`${word}${g.line}`} aria-label={`Line ${g.line}, ${word}`}>
          <div className="tests-suite"><b>Line {g.line}</b><span className="muted">{g.survivors.length} {word}</span></div>
          {g.survivors.map((s, i) => (
            <button key={i} type="button" className={cx('mut-item', s === current && 'on')} aria-pressed={s === current} onClick={() => onPick(s)}><Diff original={s.original} mutant={s.mutant} /></button>
          ))}
        </section>
  ))
  return (
    <div>
      {groups(survivors, 'missed')}
      {!survivors.length && <p className="pad muted">Your tests notice every change that you have not marked.</p>}
      <p className="pad muted">Not every missed change is a gap: some leave the contract behaving the same. Mark those as equivalent. A mark is dropped when the function changes.</p>
      {groups(equal, 'equivalent')}
    </div>
  )
}

function Annotated({ file, source, lines, survivors, current, onPick, equal, onMark }: { equal: boolean; onMark: () => void; file: string; source: string; lines: { line: number; caught: number; survived: number }[] | null; survivors: Survivor[]; current?: Survivor; onPick: (s: Survivor) => void }) {
  const at = new Map(lines?.map((l) => [l.line, l]))
  const missed = new Set(survivors.map((s) => s.line))
  return (
    <div className="mut-side">
      {current && (
        <div className="pad mut-advice">
          <div className="row">{equal ? <Badge>Equivalent</Badge> : <Badge tone="critical">Missed</Badge>}<span className="mono">{file.split('/').pop()}:{current.line}</span><span className="spacer" /><Button small title={equal ? undefined : 'This change makes no difference to what the contract does, so no test could notice it'} onClick={onMark}>{equal ? 'Not equivalent' : 'Mark as equivalent'}</Button><Button small icon="edit" onClick={() => openFile(file, current.line)}>Open in editor</Button></div>
          <p>{equal ? 'You marked this change as one that no test can notice. It is left out of the score until this function changes.' : advice(current)}</p>
        </div>
      )}
      <div className="mut-code">
        {lines && <div className="muted mut-legend">Left of each line: changes caught, of those tried</div>}
        <Code
          source={source}
          active={current && { start: current.line, end: current.line }}
          gutter={lines ? (n) => { const l = at.get(n); return l && `${l.caught}/${l.caught + l.survived}` } : undefined}
          lineClass={(n) => (missed.has(n) ? 'miss' : at.has(n) ? 'hit' : undefined)}
          onLine={(n) => { const s = survivors.find((x) => x.line === n); if (s) onPick(s) }}
        />
      </div>
    </div>
  )
}
