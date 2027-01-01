import { useEffect, useMemo, useState } from 'react'
import { LineChart } from '../components/charts'
import { LabelScope } from '../components/labels'
import { Badge, Button, Check, ErrorBox, Field, Hash, Input, Note, Section, Select, Stat, Stats } from '../components/ui'
import { compact, int } from '../lib/format'
import { build, debug, guard, openProblems, toast, useBuild, useStore, type Label } from '../store'
import type { FuzzProgress, FuzzRun, FuzzTest, FuzzTool, FuzzerStatus } from './fuzz-types'
import { saveReport } from './report'
import { callText, EXAMPLE, finding, fuzzReport, passed, proofOf, properties, replayOf, SENDERS, sequenceTest, settingText, targetId, targets, TONES, TOOL, untried, untriedText, valueText, verdict, type Repeat, type Untried } from './tests-fuzzers-model'
import { look, resetFor, startFuzzer, stopFuzzer, useFuzzers, type FuzzForm, type FuzzerRun } from './tests-fuzzers-state'
import { isBusy, useTests } from './tests-state'
import './tests-fuzzers.css'

const whole = (v: string, max: number) => (/^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= max ? undefined : `1 to ${max}`)
const copy = async (text: string, done: string) => {
  await navigator.clipboard.writeText(text)
  toast('info', done)
}

const About = () => (
  <p className="fz-text">
    <b>Medusa</b> and <b>Echidna</b> are fuzzers you install yourself: they deploy one contract and send it many sequences of calls, looking for one that makes a property false.
    Unlike Forge’s invariant tests, a property is a function named <span className="mono">property_…</span> or <span className="mono">echidna_…</span> that takes nothing and returns a bool, and <span className="mono">setUp</span>, <span className="mono">targetContract</span> and handlers do not apply.
  </p>
)

export function Fuzzers() {
  const project = useStore((s) => s.project!)
  const contracts = useStore((s) => s.contracts)
  const building = useStore((s) => s.building)
  const form = useFuzzers((s) => s.form)
  const run = useFuzzers((s) => s.run)
  const status = useFuzzers((s) => s.status)
  const statusError = useFuzzers((s) => s.statusError)
  const built = useBuild()
  const busy = useTests(isBusy)
  const list = useMemo(() => targets(contracts, form.mode), [contracts, form.mode])
  useEffect(() => resetFor(project.root), [project])
  useEffect(() => void look(), [])

  const crytic = status?.find((t) => t.name === 'crytic-compile')?.version
  const usable = crytic ? (['medusa', 'echidna'] as const).filter((n) => status!.find((t) => t.name === n)?.version) : []
  const tool: FuzzTool = usable.includes(form.tool) ? form.tool : usable[0] ?? form.tool
  const target = list.find((c) => targetId(c) === form.contract) ?? list[0]
  const edit = (patch: Partial<FuzzForm>) => useFuzzers.setState({ form: { ...form, ...patch } })
  const errors = { seconds: whole(form.seconds, 86_400), workers: whole(form.workers, 256), sequence: whole(form.sequence, 10_000) }
  const running = !!run?.running
  const start = () => {
    useFuzzers.setState({ form: { ...form, tool } })
    void startFuzzer(target!)
  }

  return (
    <div className="pad fz">
      {!run && <About />}
      {statusError && <ErrorBox error={statusError} />}
      {status && <Programs status={status} usable={usable.length > 0} />}
      {usable.length > 0 && (
        <>
          <div className="row end">
            <div className="tests-grow">
              <Field label="Contract">
                <Select value={target ? targetId(target) : ''} disabled={running || !target} onValue={(contract) => edit({ contract })}
                  options={list.length ? list.map((c) => {
                    const n = properties(c).length
                    return { value: targetId(c), label: `${c.name}${form.mode === 'property' ? ` · ${n} ${n === 1 ? 'property' : 'properties'}` : ''} · ${c.source}` }
                  }) : [{ value: '', label: 'None fits' }]} />
              </Field>
            </div>
            <div className="fz-choice"><Field label="Fuzzer"><Select value={tool} disabled={running} onValue={(v) => edit({ tool: v as FuzzTool })} options={usable.map((n) => ({ value: n, label: TOOL[n] }))} /></Field></div>
            <div className="fz-choice"><Field label="A failure is"><Select value={form.mode} disabled={running} onValue={(v) => edit({ mode: v as FuzzRun['mode'] })} options={[{ value: 'property', label: 'A false property' }, { value: 'assertion', label: 'A failed assert' }]} /></Field></div>
            <div className="fz-number"><Field label="Time limit (s)" error={errors.seconds}><Input mono inputMode="numeric" value={form.seconds} disabled={running} onValue={(seconds) => edit({ seconds })} /></Field></div>
            <div className="fz-number"><Field label="Workers" error={errors.workers}><Input mono inputMode="numeric" value={form.workers} disabled={running} onValue={(workers) => edit({ workers })} /></Field></div>
            <div className="fz-number"><Field label="Calls in a sequence" error={errors.sequence}><Input mono inputMode="numeric" value={form.sequence} disabled={running} onValue={(sequence) => edit({ sequence })} /></Field></div>
            <Check checked={form.corpus} onValue={(corpus) => !running && edit({ corpus })}>Keep the corpus</Check>
            {running
              ? <Button icon="stop" disabled={run.stopping} onClick={stopFuzzer}>{run.stopping ? 'Stopping…' : 'Stop'}</Button>
              : <Button kind="primary" icon="play" disabled={!target || busy || Object.values(errors).some(Boolean)} onClick={start}>Run fuzzer</Button>}
          </div>
          {!run && target && <p className="muted fz-text">{form.corpus ? `The corpus, inputs that reached new code, is kept in cache/studio-fuzz/${tool}/${target.name} and used again next time.` : 'Each run starts from nothing.'} The contract is deployed without arguments.</p>}
          {!target && (built.state === 'errors' || built.state === 'failed' ? (
            <div className="stack">
              <b>The build failed</b>
              <p className="muted fz-text">{built.state === 'failed' && `${built.text} `}Contracts can be listed once the project builds.</p>
              <div className="row">
                <Button icon="warning" onClick={() => openProblems()}>Open Problems</Button>
                <Button icon="layers" onClick={async () => void (await build())}>Build</Button>
              </div>
            </div>
          ) : built.state === 'building' || (built.state === 'never' && !contracts.length) ? (
            <div className="stack">
              <b>{built.title}</b>
              <p className="muted fz-text">Contracts are listed once they are built.</p>
              <div className="row"><Button icon="layers" disabled={building} onClick={async () => void (await build())}>Build</Button></div>
            </div>
          ) : (
            <div className="stack">
              <b>{form.mode === 'property' ? 'No contract with a property' : 'No contract to call'}</b>
              {built.state === 'never' && <p className="muted fz-text">{built.title}: this is what an earlier build left.</p>}
              <p className="muted fz-text">{form.mode === 'property'
                ? 'Save this as a .sol file in your test folder and build, or write such a function in a contract of your own. It must deploy without arguments. “A failed assert” needs no property.'
                : 'The project needs a contract with functions that deploys without arguments.'}</p>
              {form.mode === 'property' && <pre className="output tests-code">{EXAMPLE}</pre>}
              <div className="row">
                {form.mode === 'property' && <Button icon="copy" onClick={() => copy(EXAMPLE, 'Example copied')}>Copy example</Button>}
                <Button icon="layers" disabled={building} onClick={async () => void (await build())}>Build</Button>
              </div>
            </div>
          ))}
        </>
      )}
      {run && <Progress run={run} />}
      {run?.result && <Results run={run} testDir={project.test} />}
    </div>
  )
}

/** What is there and how to get the rest. Nothing is installed from here. */
function Programs({ status, usable }: { status: FuzzerStatus[]; usable: boolean }) {
  const missing = status.filter((t) => !t.version)
  if (!missing.length) return null
  return (
    <div className="fz-programs" role="group" aria-label="Fuzzers to install">
      {!usable && <b>To run one, install it and crytic-compile, which both need. The app installs nothing.</b>}
      {status.map((t) => (
        <div key={t.name} className="row" data-tool={t.name}>
          <b>{t.name === 'crytic-compile' ? t.name : TOOL[t.name]}</b>
          {t.version ? <span className="muted">{t.version}</span> : (
            <>
              <span className="muted">{t.path ? `found at ${t.path} but does not start. Reinstall it:` : 'not installed. To add it:'}</span>
              <code className="mono fz-install">{t.install}</code>
            </>
          )}
        </div>
      ))}
      <div><Button small icon="refresh" onClick={look}>Look again</Button></div>
    </div>
  )
}

function Progress({ run }: { run: FuzzerRun }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!run.running) return
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [run.running])
  const { request: q, result, samples } = run
  const last = samples.at(-1)
  const about = `${TOOL[q.tool]} on ${q.contract}`
  const figures = result ?? last
  const chart = (title: string, value: (s: FuzzProgress) => number | null) => {
    const points = samples.flatMap((s): [number, number][] => (value(s) === null ? [] : [[s.seconds, value(s)!]]))
    return points.length > 1 && <div className="fz-chart"><LineChart height={140} series={[{ name: title, slot: 0, points }]} x={(v) => `${Math.round(v)} s`} y={compact} yLabel={title} yMin={0} /></div>
  }
  return (
    <Section title="Progress">
      <div role="status" className="row">
        {run.running && <span className="spinner" />}
        <span>
          {run.running ? `Running ${about}: ${Math.max(0, Math.floor((now - run.started) / 1000))} s. It runs for at most ${q.seconds} s, after compiling.`
            : result ? `${about}: ${result.stopped ? 'stopped early' : 'finished'} after ${Math.round(result.seconds)} s.`
              : run.error ? `${about} did not run.` : `${about}: stopped. There are no results.`}
        </span>
      </div>
      {run.error && <ErrorBox error={run.error.message} detail={run.error.detail} />}
      {figures && (
        <Stats>
          <Stat label="Calls" value={int(figures.calls)} />
          {figures.coverage !== null && <Stat label="Coverage points" value={int(figures.coverage)} />}
          {figures.corpus !== null && <Stat label="Corpus entries" value={int(figures.corpus)} />}
          <Stat label="Broken" value={int(result ? result.tests.filter((t) => t.status === 'failed').length : last!.failed)} />
        </Stats>
      )}
      <div className="fz-charts">
        {chart('Calls', (s) => s.calls)}
        {chart('Coverage points', (s) => s.coverage)}
      </div>
      {figures && figures.coverage !== null && <p className="muted fz-text">Coverage points are counted differently by each tool: compare only runs of the same one.</p>}
    </Section>
  )
}

/** What the run has not tried, although nothing was broken. */
function UntriedNote({ of: u, request }: { of: Untried; request: FuzzRun }) {
  return (
    <Note tone="warning">
      <b>{untriedText(u, request.mode, request.tool)}</b>
      {u.sure && (
        <ul className="fz-never">
          {u.never.map((f) => (
            <li key={f.name}>
              <span className="mono">{f.name}</span>: {f.calls === 1 ? 'its only call reverted' : `all ${int(f.calls!)} calls reverted, most`} {f.reason ? <>with <span className="mono">{f.reason}</span></> : 'without a reason'}
            </li>
          ))}
        </ul>
      )}
      <p>The contract is used as it is right after its constructor. Bring about the state it needs there, or run the fuzzer on a contract of your own that deploys it, sets it up and passes on calls with inputs that fit.</p>
    </Note>
  )
}

function Results({ run, testDir }: { run: FuzzerRun; testDir: string }) {
  const result = run.result!
  const { tool, mode } = run.request
  const repeat: Repeat = { tool, mode, contract: run.contract, testDir }
  const names = useMemo(() => Object.fromEntries(Object.entries(SENDERS).map(([a, name]): [string, Label] => [a, { name }])), [])
  const u = untried(run.contract, result, run.unfinished)
  const tests = result.tests.map((t) => ({ t, v: verdict(t, result.calls, mode, u) })).sort((a, b) => TONES.indexOf(a.v.tone) - TONES.indexOf(b.v.tone))
  return (
    <LabelScope.Provider value={names}>
      <Section title={mode === 'property' ? 'Properties' : 'Functions checked for assertions'} actions={<Button small icon="save" title="Save these results in reports/" onClick={() => void saveReport('tests', fuzzReport(run.request, run.version, run.started, result, u))}>Save…</Button>}>
        {!tests.length && <Note tone="warning">{TOOL[tool]} checked nothing in this contract.</Note>}
        {u && <UntriedNote of={u} request={run.request} />}
        <ul className="fz-tests">
          {tests.map(({ t, v }) => (
            <li key={t.name}>
              <div className="row"><Badge tone={v.tone}>{v.word}</Badge><span className="mono tests-wrap">{t.name}</span></div>
              {t.reason && <div className="muted tests-wrap">{t.reason}</div>}
              {t.status === 'failed' && <Broken repeat={repeat} test={t} />}
            </li>
          ))}
        </ul>
        {tests.some(({ v }) => v.tone === 'good') && <p className="muted fz-text">Not broken is not proven: a longer or luckier run may still break it.</p>}
      </Section>
    </LabelScope.Provider>
  )
}

function Broken({ repeat, test: t }: { repeat: Repeat; test: FuzzTest }) {
  const [shown, setShown] = useState(false)
  const busy = useTests((s) => !!s.running || s.campaigning)
  const written = useMemo(() => {
    try {
      return { code: sequenceTest(repeat, t).code }
    } catch (e) {
      return { why: (e as Error).message }
    }
  }, [repeat.contract, repeat.tool, repeat.mode, repeat.testDir, t])
  const step = () => {
    const { path, code, test } = replayOf(repeat, t)
    // The call that broke the property is the last of the sequence, before the one that checks it.
    const last = t.sequence.at(-1)
    const open = repeat.mode === 'property' ? { contract: targetId(repeat.contract), skip: last?.function ? 1 : 0 } : undefined
    debug({ kind: 'test', name: `${repeat.contract.name}.${t.name}`, open, labels: Object.fromEntries(Object.entries(SENDERS).map(([a, name]) => [a, { name }])), opts: { matchPath: path, matchContract: '^StudioReplay$', matchTest: `^${test}\\(`, replay: { path, code } } })
  }
  const audit = () => guard(async () => {
    const { addProven } = await import('./audit-state')
    await addProven(finding(repeat, t), (id) => proofOf(repeat, t, id))
  })
  return (
    <div className="stack fz-broken">
      {t.sequence.length ? (
        <ol className="tests-steps">
          {t.sequence.map((s, i) => (
            <li key={i}>
              <span className="tests-no">{i + 1}</span>
              <div>
                <div className="tests-wrap mono">{callText(s)}</div>
                <div className="muted tests-wrap">
                  {s.function && <>from <Hash value={s.sender as `0x${string}`} /></>}
                  {BigInt(s.value) > 0n && ` · ${valueText(s.value)}`}
                  {passed(s) && `${s.function ? ' · after ' : ''}${passed(s)}`}
                </div>
              </div>
            </li>
          ))}
        </ol>
      ) : <p className="muted">No call is needed: it is broken right after deployment.</p>}
      <div className="row">
        <Button small icon="copy" disabled={!written.code} onClick={() => copy(written.code!, 'Foundry test copied')}>Copy as Foundry test</Button>
        <Button small kind="ghost" disabled={!written.code} aria-expanded={shown} onClick={() => setShown(!shown)}>{shown ? 'Hide code' : 'Show code'}</Button>
        <Button small icon="bug" disabled={!written.code || busy} title="Run this sequence as a temporary test and step through its opcodes" onClick={step}>Debug opcodes</Button>
        <Button small icon="shield" onClick={audit}>Add to audit</Button>
      </div>
      {written.why ? <Note tone="warning">No Foundry test can be written: {written.why}.</Note>
        : <p className="muted fz-text">Save the test in {repeat.testDir}/ (it needs forge-std). It starts like {settingText(repeat.tool)}.</p>}
      {shown && written.code && <pre className="output tests-code">{written.code}</pre>}
    </div>
  )
}
