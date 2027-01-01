import { useEffect, useMemo, useRef, useState } from 'react'
import { toFunctionSelector, type AbiFunction } from 'viem'
import { call } from '../backend'
import { CallTree } from '../components/CallTree'
import { LabelScope, type Labels } from '../components/labels'
import { BarChart, Meter } from '../components/charts'
import { Badge, Button, ErrorBox, Hash, KV, Note, Section, Stat, Stats, Tabs } from '../components/ui'
import { decodeCall } from '../lib/abi'
import { int } from '../lib/format'
import { debug, get, labelFor, openFile, shared, toast, useStore, type Label, type TestRun } from '../store'
import { regressionProof } from './audit-model'
import type { TestTarget } from './dbg-load'
import { Target } from './tests-sequence'
import { CONSOLE, VM, labeledAddresses, regressionTest, testedNothing, toFrame, untested, untestedText, type Phase, type Test, type Traces } from './tests-model'
import { run, useTests } from './tests-state'
import { again, matchFor, reachesOutside } from './tests-model'

export const STATUS = {
  Success: { tone: 'good', word: 'Passed', icon: 'check' },
  Failure: { tone: 'critical', word: 'Failed', icon: 'cross' },
  Skipped: { tone: 'warning', word: 'Skipped', icon: 'warning' },
  /** It passed, which says nothing: no call of the campaign succeeded. */
  Nothing: { tone: 'serious', word: 'Tested nothing', icon: 'warning' },
} as const
export const shownAs = (t: Parameters<typeof testedNothing>[0]): keyof typeof STATUS => (testedNothing(t) ? 'Nothing' : t.status)
export const StatusBadge = ({ as }: { as: keyof typeof STATUS }) => <Badge tone={STATUS[as].tone}>{STATUS[as].word}</Badge>
/** What a campaign that passed has not tested, and what usually helps. */
export function UntestedNote({ test }: { test: Test }) {
  const u = untested(test)
  if (!u) return null
  return (
    <Note tone="warning">
      <b>{untestedText(u)}</b> {u.calls > 0 && <>Often <span className="mono">setUp</span> has to bring about a state first, or the inputs have to be narrowed: call the contract through a handler that uses <span className="mono">bound</span> and <span className="mono">vm.prank</span>, and name the handler with <span className="mono">targetContract</span>.</>}
    </Note>
  )
}
export const msText = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`)
const shortName = (s: string) => s.split(':').pop()!

export async function openTest(t: Test) {
  const needle = `function ${t.handler ? 'setUp' : t.fn}(`
  const hits = await call<{ path: string; line: number }[]>('project.search', { query: needle })
  // Inherited tests are declared in another file than the suite's.
  const hit = hits.find((h) => h.path === t.path) ?? hits[0]
  openFile(hit?.path ?? t.path, hit?.line ?? 1)
}

async function audit(t: Test, seed?: string) {
  const { addIssue, addProven } = await import('./audit-state')
  const issue = { title: `${t.contract}.${t.fn} fails`, description: t.reason ? `The test fails with: ${t.reason}` : '', origin: `test: ${t.contract}.${t.name}` }
  const itself = { path: t.path, contract: t.contract, test: t.fn, shows: 'fails' as const }
  // A campaign draws new inputs each time, which may miss the flaw: the proof repeats the ones that failed.
  // That needs `vm`, so a test contract made with forge-std.
  const random = (t.kind === 'fuzz' || t.kind === 'invariant') && t.counterexample && shared.find(t.contract)?.abi.some((x) => x.type === 'function' && x.name === 'IS_TEST')
  if (random) await addProven(issue, (id, testDir) => regressionProof(id, testDir, t, regressionTest(t, seed)), itself)
  else await addIssue({ ...issue, ...(/^(test|invariant)/.test(t.fn) && { proof: itself }) })
}

/** The calls that a test has made. They are nearly all that a run leaves, so they stay in the core until somebody looks. */
function useTraces(id: number | undefined, t: Test) {
  const of = `${id} ${t.suite} ${t.entry}`
  const [found, setFound] = useState<{ of: string; traces: Traces | null }>()
  useEffect(() => {
    let live = true
    const show = (traces: Traces | null) => live && setFound({ of, traces })
    call<Traces | null>('forge.traces', { id, suite: t.suite, test: t.entry }).then(show, () => show(null))
    return () => void (live = false)
  }, [of])
  return found?.of === of ? found.traces : undefined
}
const NONE: Traces = []

/** What a project may do that a test could leave behind. */
const LASTING = ['ffi', 'write', 'comment', 'env', 'unreadable']
/**
 * While somebody reads why a test has failed, the debugger gets its run ready. Only of one that leaves nothing behind
 * when it runs once more.
 */
function usePrepared(target: TestTarget, wanted: boolean) {
  const harmless = useStore((s) => !!s.trust?.trusted && !s.trust.powers.some((p) => LASTING.includes(p.kind)))
  const now = useRef(target)
  now.current = target
  const key = JSON.stringify(target.opts)
  useEffect(() => {
    if (!wanted || !harmless) return
    let drop: (() => void) | undefined, live = true
    const opened = () => { const t = get().debugTarget; return t?.kind === 'test' && JSON.stringify(t.opts) === key }
    // Not for each test that somebody passes on the way through the list.
    const timer = setTimeout(() => void import('./dbg-load').then((m) => { if (live && !opened()) drop = m.prepare(now.current) }), 200)
    return () => {
      live = false
      clearTimeout(timer)
      drop?.()
    }
  }, [key, wanted, harmless])
}

export function Detail({ test: t, run: { result, opts, traces: id } }: { test: Test; run: TestRun }) {
  const seed = opts.fuzzSeed as string | undefined
  const running = useTests((s) => !!s.running || s.campaigning)
  const busy = useStore((s) => !s.project)
  const contracts = useStore((s) => s.contracts)
  const found = useTraces(id, t), traces = found ?? NONE
  // These addresses exist only inside the test run, so their names must not reach the live chain's.
  const names = useMemo(() => nameAddresses(traces, t, labeledAddresses(result, t)), [traces, t, result, contracts])
  const cx = t.counterexample
  const usedSeed = cx?.calls[0]?.fuzz_seed ?? (t.kind === 'fuzz' || t.kind === 'invariant' ? seed : undefined)
  const target: TestTarget = { kind: 'test', name: t.name, labels: names, opts: again(t, opts) }
  const cheatcodes = useStore((s) => s.cheatcodes?.abi)
  const outside = useMemo(() => reachesOutside(traces, cheatcodes), [traces, cheatcodes])
  usePrepared(target, t.status === 'Failure' && !!found && !outside && !opts.forkUrl && !running)
  return (
    <LabelScope.Provider value={names}>
    <div className="pad">
      <div className="stack">
        <div className="row">
          <StatusBadge as={shownAs(t)} />
          <h2 className="tests-title">{t.name}</h2>
        </div>
        <div className="muted tests-wrap">{t.contract} · {t.path} · {t.kind} · {msText(t.ms)}{t.gas !== undefined && ` · ${int(t.gas)} gas`}</div>
        <div className="row">
          <Button small icon="code" onClick={() => openTest(t)}>Open test</Button>
          <Button small icon="play" disabled={busy || running} onClick={() => void run(`${t.contract}.${t.fn}`, { ...matchFor([t]), matchPath: t.path })}>Run this test</Button>
          {t.status === 'Failure' && <Button small icon="shield" title="Record this failure as an audit finding, with this test as its proof" onClick={() => audit(t, usedSeed)}>Add to audit</Button>}
          {t.status !== 'Skipped' && <Button small icon="bug" disabled={busy || running} title="Run it again and step through its opcodes" onClick={() => debug({ ...target })}>Debug opcodes</Button>}
        </div>
      </div>
      {t.status === 'Failure' && t.reason && <ErrorBox error={t.reason} />}
      {t.status === 'Skipped' && t.reason && <div className="note">{t.reason}</div>}
      <UntestedNote test={t} />
      {t.predicates && <Predicates test={t} />}
      {cx && <CounterexampleView test={t} seed={usedSeed} />}
      {t.status === 'Failure' && !cx && t.kind === 'invariant' && <p className="muted">Forge reported no call sequence: the invariant already fails right after setUp, or the failure was not minimised.</p>}
      {t.kind === 'fuzz' && (
        <Section title="Fuzz campaign">
          <Stats>
            <Stat label="Runs" value={int(t.runs ?? 0)} sub={t.runs ? undefined : 'failed before completing one'} />
            <Stat label="Mean gas" value={t.runs ? int(t.mean ?? 0) : '—'} />
            <Stat label="Median gas" value={t.runs ? int(t.median ?? 0) : '—'} />
            {usedSeed && <Stat label="Seed" value={<span className="tests-seed"><Hash value={usedSeed} label={false} /></span>} />}
          </Stats>
        </Section>
      )}
      {t.kind === 'invariant' && <InvariantStats test={t} seed={usedSeed} />}
      {t.logs.length > 0 && <Section title="Logs"><div className="output">{t.logs.join('\n')}</div></Section>}
      <TraceView key={t.id} traces={traces} />
      {found === null && t.status !== 'Skipped' && <p className="muted">The calls of this test are not kept any more. Run it again to see them.</p>}
    </div>
    </LabelScope.Provider>
  )
}

function Predicates({ test: t }: { test: Test }) {
  const held = t.predicates!.filter((p) => p.status === 'Success').length
  // They held, as nothing ever changed.
  const as = testedNothing(t) ? STATUS.Nothing : { tone: 'good', word: 'Held' } as const
  return (
    <Section title={`Invariants checked in this campaign: ${held} held, ${t.predicates!.length - held} broken`}>
      <ul className="tests-predicates">
        {t.predicates!.map((p) => (
          <li key={p.name}>
            <Badge tone={p.status === 'Success' ? as.tone : 'critical'}>{p.status === 'Success' ? as.word : 'Broken'}</Badge>
            <span className="mono">{p.name}</span>
            {p.reason && <span className="muted tests-wrap">{p.reason}</span>}
          </li>
        ))}
      </ul>
    </Section>
  )
}

function InvariantStats({ test: t, seed }: { test: Test; seed?: string }) {
  const rate = t.calls ? (t.reverts ?? 0) / t.calls : 0
  const metrics = Object.entries(t.metrics ?? {}).sort((a, b) => b[1].calls - a[1].calls)
  const discards = metrics.some(([, m]) => m.discards > 0)
  return (
    <Section title="Invariant campaign">
      <Stats>
        <Stat label="Runs" value={int(t.runs ?? 0)} />
        <Stat label="Calls" value={int(t.calls ?? 0)} />
        <Stat label="Reverts" value={int(t.reverts ?? 0)} />
        <Stat label="Revert rate" value={`${(rate * 100).toFixed(1)}%`} />
        {seed && <Stat label="Seed" value={<span className="tests-seed"><Hash value={seed} label={false} /></span>} />}
      </Stats>
      <Meter label="Revert rate" value={rate} tone={rate > 0.5 ? 'critical' : rate > 0.1 ? 'warning' : 'good'} />
      {metrics.length > 0 && (
        <>
          <div className="muted">Calls per target function</div>
          <BarChart
            format={int}
            rows={metrics.map(([name, m]) => ({
              label: shortName(name),
              values: [
                { value: m.calls, slot: 0, name: 'Calls' },
                { value: m.reverts, slot: 1, name: 'Reverts' },
                ...(discards ? [{ value: m.discards, slot: 3, name: 'Discards' }] : []),
              ],
            }))}
          />
        </>
      )}
    </Section>
  )
}

function CounterexampleView({ test: t, seed }: { test: Test; seed?: string }) {
  const cx = t.counterexample!
  const contracts = useStore((s) => s.contracts)
  const [shown, setShown] = useState(false)
  const code = useMemo(() => regressionTest(t, seed), [t, seed])
  const argsOf = (x: (typeof cx.calls)[number]) => {
    const known = x.contract_name ? shared.find(shortName(x.contract_name)) : contracts.find((c) => c.name === t.contract)
    const d = decodeCall(x.calldata, known ? [known] : [])
    return d?.args ?? (x.args ? [{ name: 'args', type: '', value: x.args }] : [])
  }
  const copy = async () => {
    setShown(true)
    await navigator.clipboard.writeText(code)
    toast('info', 'Regression test copied')
  }
  return (
    <Section
      title="Counterexample"
      actions={<div className="row">
        <Button small kind="ghost" aria-expanded={shown} onClick={() => setShown(!shown)}>{shown ? 'Hide code' : 'Show code'}</Button>
        <Button small icon="copy" onClick={copy}>Copy as regression test</Button>
      </div>}
    >
      {shown && <pre className="output tests-code">{code}</pre>}
      {cx.sequence ? (
        <>
          <div className="muted">
            {cx.calls.length} call{cx.calls.length === 1 ? '' : 's'} after shrinking{cx.original !== undefined && `, from ${int(cx.original)} originally`}
          </div>
          <ol className="tests-steps">
            {cx.calls.map((x, i) => (
              <li key={i}>
                <span className="tests-no">{i + 1}</span>
                <div>
                  <div className="tests-wrap mono">
                    <Target call={x} calls={cx.calls} />.{x.func_name ?? x.calldata.slice(0, 10)}({argsOf(x).map((a) => `${a.name}: ${a.value}`).join(', ')})
                  </div>
                  <div className="muted tests-wrap">
                    from <Hash value={x.sender} />
                    {Number(x.warp) > 0 && ` · after ${int(BigInt(x.warp!))} s`}
                    {Number(x.roll) > 0 && ` · after ${int(BigInt(x.roll!))} blocks`}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <KV rows={[
          ...argsOf(cx.calls[0]).map((a): [React.ReactNode, React.ReactNode] => [<span className="mono">{a.name} <span className="muted">{a.type}</span></span>, <span className="mono">{a.value}</span>]),
          ['Sender', <Hash value={cx.calls[0].sender} />],
          ...(seed ? [['Seed', <Hash value={seed} label={false} />] as [React.ReactNode, React.ReactNode]] : []),
        ]} />
      )}
    </Section>
  )
}

/** Names every address of a trace: cheatcodes, forge labels, then ABI matches. */
export function nameAddresses(traces: Traces, t: Test, forgeLabels: Record<string, string>): Labels {
  const known = shared.known()
  const names = new Map<string, Label>()
  const calls = new Map<string, Set<string>>()
  for (const [, { arena }] of traces) {
    for (const { trace } of arena) {
      const a = trace.address.toLowerCase()
      if (trace.kind.startsWith('CREATE')) {
        const c = known.find((k) => k.bytecode?.length > 2 && trace.data.startsWith(k.bytecode))
        if (c) names.set(a, labelFor(c.name, c))
      } else if (trace.data.length >= 10) {
        if (!calls.has(a)) calls.set(a, new Set())
        calls.get(a)!.add(trace.data.slice(0, 10))
      }
    }
  }
  const selectors = known.map((c) => ({ c, set: new Set(c.abi.filter((i): i is AbiFunction => i.type === 'function').map((i) => toFunctionSelector(i) as string)) }))
  for (const [a, used] of calls) {
    if (names.has(a)) continue
    const hit = selectors.find(({ set }) => [...used].every((s) => set.has(s)))
    if (hit) names.set(a, labelFor(hit.c.name, hit.c))
  }
  // The test contract is what Setup and Execution call into.
  const root = traces.find(([p]) => p !== 'Deployment')?.[1].arena[0]?.trace.address.toLowerCase()
  if (root) names.set(root, labelFor(t.contract, shared.find(t.contract)))
  for (const [a, name] of Object.entries(forgeLabels)) names.set(a.toLowerCase(), { ...names.get(a.toLowerCase()), name })
  names.set(VM, { name: 'vm', contract: 'Vm' })
  names.set(CONSOLE, { name: 'console' })
  return Object.fromEntries(names)
}

const MAX_TREES = 60

function TraceView({ traces }: { traces: Traces }) {
  const phases = (['Setup', 'Execution', 'Deployment'] as Phase[]).filter((p) => traces.some(([q]) => q === p))
  const [picked, setPhase] = useState<Phase>('Execution')
  const phase = phases.includes(picked) ? picked : phases[0]
  const frames = useMemo(() => traces.filter(([p]) => p === phase).map(([, a]) => toFrame(a)), [traces, phase])

  if (!phase) return null
  // The end of a long campaign is what matters.
  const hidden = Math.max(0, frames.length - MAX_TREES)
  return (
    <Section title="Execution trace" actions={<Tabs value={phase} onValue={setPhase} tabs={phases.map((p) => ({ id: p, label: p }))} />}>
      {hidden > 0 && <div className="muted">Showing the last {MAX_TREES} of {int(frames.length)} calls.</div>}
      <div className="tests-trace">
        {frames.slice(hidden).map((f, i) => <CallTree key={`${phase}${i}`} root={f} />)}
      </div>
    </Section>
  )
}
