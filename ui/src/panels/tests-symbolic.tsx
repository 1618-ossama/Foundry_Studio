import { useEffect, useMemo, useState } from 'react'
import { call } from '../backend'
import { useWidth } from '../components/charts'
import { Badge, Button, cx, Empty, ErrorBox, Field, Input, KV, Note, Section, Select, Split, Stat, Stats, type Tone } from '../components/ui'
import { errText, int } from '../lib/format'
import { build, debug, toast, useStore } from '../store'
import { candidates, filterFor, isDynamic, readProperties, type Outcome, type Property } from './symbolic-model'
import { forgetFailures } from './tests-campaigns-state'
import { msText, nameAddresses, openTest } from './tests-detail'
import { Sequence } from './tests-sequence'
import { exactly, findTraces, labeledAddresses, regressionTest } from './tests-model'
import { cancelAnalysis, prove, useTests, type Solver, type SymbolicForm, type SymbolicRun } from './tests-state'

const OUTCOME: Record<Outcome, { tone: Tone; word: string; count: string }> = {
  proved: { tone: 'good', word: 'Holds', count: 'Hold' },
  broken: { tone: 'critical', word: 'Broken', count: 'Broken' },
  undecided: { tone: 'warning', word: 'Undecided', count: 'Undecided' },
  failed: { tone: 'critical', word: 'Did not run', count: 'Did not run' },
}
const EXAMPLE = `/// For every amount, a deposit is credited in full.
function check_DepositIsCredited(uint128 amount) public {
    vault.deposit{value: amount}();
    assertEq(vault.balanceOf(address(this)), amount);
}`
const LIMITS: { key: keyof SymbolicForm; label: string; placeholder: string; max: number }[] = [
  { key: 'timeout', label: 'Seconds per question', placeholder: '30', max: 86_400 },
  { key: 'maxPaths', label: 'Paths to follow', placeholder: '1024', max: 4_294_967_295 },
  { key: 'loopBound', label: 'Loop iterations', placeholder: 'no limit', max: 4_294_967_295 },
  { key: 'invariantDepth', label: 'Calls per sequence', placeholder: '10', max: 4_294_967_295 },
]
const problem = (v: string, max: number) => (!v.trim() || (/^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= max) ? undefined : 'Whole number above 0')

export function SymbolicView() {
  const contracts = useStore((s) => s.contracts)
  const building = useStore((s) => s.building)
  const run = useTests((s) => s.symbolic)
  const form = useTests((s) => s.symbolicForm)
  const stopping = useTests((s) => s.stopping)
  const busy = useTests((s) => !!s.running || !!s.sweep?.running || !!s.mutation?.running || s.campaigning)
  const [solvers, setSolvers] = useState<Solver[]>()
  const [picked, setPicked] = useState('')
  const [lookup, setLookup] = useState<string>()
  const properties = useMemo(() => candidates(contracts), [contracts])
  const find = async () => {
    setLookup(undefined)
    try {
      setSolvers(await call<Solver[]>('symbolic.solvers'))
    } catch (e) {
      setLookup(errText(e))
    }
  }
  useEffect(() => void find(), [])

  const edit = (patch: Partial<SymbolicForm>) => useTests.setState({ symbolicForm: { ...form, ...patch } })
  const solver = solvers?.find((s) => s.name === form.solver) ?? solvers?.[0]
  const plain = properties.filter((p) => !p.invariant), invariants = properties.filter((p) => p.invariant)
  const property = properties.find((p) => p.id === picked)
  const allInvariants = !property && (picked === 'invariants' || !plain.length)
  const sequences = property ? !!property.invariant : allInvariants
  const limits = LIMITS.filter((l) => sequences || l.key !== 'invariantDepth')
  const invalid = limits.some((l) => problem(form[l.key], l.max))
  const start = () => solver && void prove(property ? `${property.contract}.${property.fn}` : allInvariants ? 'all invariants' : 'all properties', solver.name, filterFor(property, allInvariants))

  if (!properties.length) return (
    <div className="pad">
      <Empty icon="search" title="No properties yet">
        <p>A property is a test function that starts with <code>check_</code> (an <code>invariant_</code> function can be checked here too). Instead of trying examples, symbolic testing looks at all inputs at once and either finds one that breaks an assertion or shows that none does.</p>
        <pre className="output tests-code sym-example">{EXAMPLE}</pre>
        <div className="row">
          <Button icon="copy" onClick={async () => { await navigator.clipboard.writeText(EXAMPLE); toast('info', 'Example copied') }}>Copy example</Button>
          <Button icon="layers" disabled={building} onClick={async () => void (await build())}>Build again</Button>
        </div>
        <p className="muted">The Starter sample has two.</p>
      </Empty>
    </div>
  )
  return (
    <div className="fill">
      <div className="pad mut-form">
        <div className="row end">
          <div className="tests-grow">
            <Field label="Property"><Select value={property?.id ?? (allInvariants ? 'invariants' : '')} onValue={setPicked} disabled={run?.running} options={[
              ...(plain.length ? [{ value: '', label: `All ${plain.length} properties` }] : []),
              ...(invariants.length ? [{ value: 'invariants', label: invariants.length === 1 ? 'All invariants (1)' : `All ${invariants.length} invariants` }] : []),
              ...properties.map((p) => ({ value: p.id, label: p.id.split(':').pop()! })),
            ]} /></Field>
          </div>
          {run?.running
            ? <Button icon="stop" disabled={stopping} onClick={() => cancelAnalysis('--symbolic')}>{stopping ? 'Stopping…' : 'Stop'}</Button>
            : <Button kind="primary" icon="play" disabled={!solver || busy || invalid} onClick={start}>Prove</Button>}
        </div>
        {solvers && !solver && (
          <Note tone="warning">
            <b>No solver found.</b> Forge needs one to reason about all inputs, and does not bring its own. Z3 is the usual choice:
            <KV rows={[['Ubuntu, Debian', <code>sudo apt install z3</code>], ['Fedora', <code>sudo dnf install z3</code>], ['Arch', <code>sudo pacman -S z3</code>]]} />
            <div className="row"><Button small icon="refresh" onClick={find}>Check again</Button></div>
          </Note>
        )}
        {lookup && <ErrorBox error={lookup} />}
        {solver && (
          <div className="sym-limits">
            <Field label="Solver"><Select value={solver.name} onValue={(v) => edit({ solver: v })} disabled={run?.running} options={solvers!.map((s) => ({ value: s.name, label: s.version || s.name }))} /></Field>
            {limits.map((l) => <Field key={l.key} label={l.label} error={problem(form[l.key], l.max)}><Input mono inputMode="numeric" placeholder={l.placeholder} value={form[l.key]} disabled={run?.running} onValue={(v) => edit({ [l.key]: v })} /></Field>)}
          </div>
        )}
        {sequences && <p className="muted sym-text">For an invariant the solver follows every sequence of calls up to that many, within the seconds allowed. Forge needs <code>targetSender</code> in setUp for this, and also fuzzes the invariant as under Run tests.</p>}
        {run?.running && <div className="row muted" role="status"><span className="spinner" />Following every path through {run.label}…</div>}
        {run?.error && <ErrorBox error={run.error.message} detail={run.error.detail} />}
      </div>
      {run?.result && <Results run={run} />}
    </div>
  )
}

function Results({ run }: { run: SymbolicRun }) {
  const properties = useMemo(() => readProperties(run.result!), [run.result])
  const [selected, setSelected] = useState<string>()
  const [ref, width] = useWidth()
  const current = properties.find((p) => p.test.id === selected) ?? properties[0]
  const narrow = width < 700
  if (!current) return <Empty icon="search" title="Nothing ran">Forge found no property that matches. Build the project again if you renamed one.</Empty>
  return (
    <div className="fill mut-report" ref={ref}>
      <div className="mut-summary">
        <Stats>{(['proved', 'broken', 'undecided', 'failed'] as const).filter((o) => o !== 'failed' || properties.some((p) => p.outcome === o)).map((o) => {
          const n = properties.filter((p) => p.outcome === o).length
          return <Stat key={o} label={OUTCOME[o].count} value={<b className={cx(n > 0 && OUTCOME[o].tone === 'critical' && 'bad')}>{int(n)}</b>} />
        })}</Stats>
      </div>
      <div className="grow">
        <Split key={String(narrow)} vertical={narrow} size={narrow ? 35 : 38}>
          <div>{properties.map((p) => (
            <button key={p.test.id} type="button" className={cx('sym-item', p === current && 'on')} aria-pressed={p === current} onClick={() => setSelected(p.test.id)}>
              <Badge tone={OUTCOME[p.outcome].tone}>{OUTCOME[p.outcome].word}</Badge>
              <span className="mono tests-wrap">{p.test.name}</span><span className="muted nowrap">{msText(p.test.ms)}</span>
            </button>
          ))}</div>
          <Detail key={current.test.id} p={current} run={run} />
        </Split>
      </div>
    </div>
  )
}

function Detail({ p, run }: { p: Property; run: SymbolicRun }) {
  const { test: t, bounds: b } = p
  const cex = t.counterexample?.calls[0]
  const invariant = t.kind === 'invariant'
  const [forgotten, setForgotten] = useState(false)
  const code = useMemo(() => (t.counterexample ? regressionTest(t) : ''), [t])
  const [shown, setShown] = useState(false)
  const step = () => debug({ kind: 'test', name: t.name, labels: nameAddresses(findTraces(run.result!, t), t, labeledAddresses(run.result!, t)), opts: { ...exactly(t), solver: run.solver, invariantSymbolicDepth: b?.calls } })
  const forget = async () => {
    await forgetFailures({ kind: 'invariant', contract: t.contract, fn: t.fn })
    setForgotten(true)
  }
  const copy = async () => {
    setShown(true)
    await navigator.clipboard.writeText(code)
    toast('info', 'Regression test copied')
  }
  return (
    <div className="pad">
      <div className="stack">
        <div className="row"><Badge tone={OUTCOME[p.outcome].tone}>{OUTCOME[p.outcome].word}</Badge><h2 className="tests-title">{t.name}</h2></div>
        <div className="muted tests-wrap">{t.contract} · {t.path}</div>
        <div className="row">
          <Button small icon="code" onClick={() => openTest(t)}>Open test</Button>
          {cex && <Button small icon="bug" title="Run the counterexample and step through its opcodes" onClick={step}>Debug opcodes</Button>}
        </div>
      </div>
      {p.outcome === 'proved' && invariant && <p className="sym-text">No sequence of up to {int(b?.calls ?? 0)} calls breaks it, within the limits below. Longer sequences were only fuzzed, {int(t.runs ?? 0)} runs.</p>}
      {p.outcome === 'proved' && !invariant && <p className="sym-text">No input breaks an assertion, within the limits below. {p.paths === 1 ? 'There is one path' : `All ${int(p.paths)} paths`} through this property {p.paths === 1 ? 'and it was' : 'were'} followed.</p>}
      {p.outcome === 'undecided' && <><Note tone="warning">No answer: {p.reason}</Note><p className="sym-text">{p.advice}</p>{invariant && t.status === 'Success' && <p className="muted sym-text">Fuzzing it, {int(t.runs ?? 0)} runs, found no sequence that breaks it either. That is no proof.</p>}</>}
      {p.outcome === 'failed' && <ErrorBox error={p.reason ?? 'Forge gave no reason'} />}
      {p.outcome === 'broken' && (
        <>
          <ErrorBox error={p.reason ?? 'An assertion failed'} />
          <Section title="Counterexample" actions={<div className="row"><Button small kind="ghost" aria-expanded={shown} onClick={() => setShown(!shown)}>{shown ? 'Hide code' : 'Show code'}</Button><Button small icon="copy" onClick={copy}>Copy as regression test</Button></div>}>
            {shown && <pre className="output tests-code">{code}</pre>}
            {invariant && t.counterexample && <Sequence calls={t.counterexample.calls} />}
            {invariant && (
              <>
                <p className="muted sym-text">
                  {p.foundBy === 'solver' ? `The solver found this sequence.${p.confirmed ? ' Forge sent these calls for real and the invariant broke.' : ''}`
                    : p.foundBy === 'fuzzing' ? 'Fuzzing found this sequence, not the solver: it is longer than the solver followed, or the solver gave no answer.'
                      : 'Forge replayed a failure it had saved, and did not search. Forget it and prove again to have the solver look.'}
                </p>
                <p className="muted sym-text">{forgotten ? 'Saved failures forgotten.' : 'Forge saves such a sequence and replays it first in later runs, under Run tests too.'}</p>
                {!forgotten && <div className="row"><Button small icon="trash" onClick={forget}>Forget saved failures</Button></div>}
              </>
            )}
            {!invariant && cex && <div className="output sym-args">{t.fn}({cex.args ?? cex.calldata})</div>}
            {!invariant && <p className="muted">{p.confirmed ? 'Forge ran the test with this input and it failed, so this is a real failure.' : 'Forge could not reproduce this by running the test, so check it by hand.'}</p>}
          </Section>
        </>
      )}
      {p.outcome !== 'failed' && p.foundBy !== 'saved' && (
        <Section title="How far it looked">
          <Stats>
            <Stat label="Paths followed" value={int(p.paths)} sub={b && `limit ${int(b.paths)}`} />
            <Stat label="Questions asked" value={int(p.questions)} />
            <Stat label="Solver time" value={msText(p.solverMs)} sub={b && `limit ${int(b.timeout)} s each`} />
          </Stats>
          {b && <KV rows={[...(b.calls === undefined ? [] : [['Calls per sequence', `at most ${int(b.calls)}`] as [string, string]]), ['Steps per path', `at most ${int(b.depth)}`], ['Loop iterations', b.loop === null ? 'no limit of their own' : `at most ${int(b.loop)}`]]} />}
          {b && isDynamic(t.name) && <Note tone="warning">Arrays, strings and bytes are only tried at limited lengths (forge’s setting is {int(b.length)}).</Note>}
          <p className="muted sym-text">Only a failed assertion counts as broken. An input for which the property reverts for another reason, such as a <code>require</code>, is passed over without a word.</p>
          {p.assumptions.map((a) => <p key={a} className="muted sym-text">{a}</p>)}
        </Section>
      )}
    </div>
  )
}
