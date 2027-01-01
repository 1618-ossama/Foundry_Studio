import { useEffect, useMemo, useState } from 'react'
import { LineChart } from '../components/charts'
import { Badge, Button, Check, cx, Empty, ErrorBox, Field, Input, Modal, Note, Section, Select, Stat, Stats } from '../components/ui'
import { compact, int } from '../lib/format'
import { build, debug, toast, useStore, type Label } from '../store'
import { entryCalls, entryTest, readProgress, replayFile, targets, title, type Broken, type Entry, type Sample, type Target } from './tests-campaigns-model'
import { campaignJob, clearCorpus, forgetFailures, loadCorpus, minimiseCorpus, minimiseEntry, replayEntry, request, resetFor, startCampaign, stopCampaign, useCampaigns, type CampaignRun } from './tests-campaigns-state'
import { msText, shownAs, StatusBadge, UntestedNote } from './tests-detail'
import { allTests, exactly, parseResult, regressionTest, type Call, type Test } from './tests-model'
import { Sequence } from './tests-sequence'
import { useTests } from './tests-state'
import './tests-campaigns.css'

/** How many entries are listed before "Show more". */
const PAGE = 20
const whole = (v: string, max: number) => /^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= max
const labels = (calls: Call[]): Record<string, Label> =>
  Object.fromEntries(calls.flatMap((c) => {
    const name = c.contract_name?.split(':').pop()
    return name && c.addr ? [[c.addr.toLowerCase(), { name, contract: name }]] : []
  }))
const copy = async (code: string) => {
  await navigator.clipboard.writeText(code)
  toast('info', 'Regression test copied')
}

export function Campaigns() {
  const project = useStore((s) => s.project)
  const contracts = useStore((s) => s.contracts)
  const building = useStore((s) => s.building)
  const form = useCampaigns((s) => s.form)
  const run = useCampaigns((s) => s.run)
  const busy = useTests((s) => !!s.running || !!s.sweep?.running || !!s.mutation?.running || !!s.symbolic?.running || s.campaigning)
  const list = useMemo(() => targets(contracts), [contracts])
  const target = list.find((t) => t.id === form.target) ?? list.find((t) => t.kind === 'invariant') ?? list[0]
  // A directory set in foundry.toml is used whether asked for or not.
  const configured = useCampaigns((s) => s.corpus?.id === target?.id && !!s.corpus?.data?.configured)
  const edit = (patch: Partial<typeof form>) => useCampaigns.setState({ form: { ...form, ...patch } })
  useEffect(() => resetFor(project?.root ?? null), [project])
  // Also after a campaign that ran while the panel was closed.
  useEffect(() => {
    if (target && !useCampaigns.getState().run?.running) void loadCorpus(target)
  }, [target?.id])

  if (!target) return (
    <Empty icon="flask" title="No fuzz or invariant test">
      <p>A campaign runs one test whose inputs forge makes up: a test with parameters, or an <span className="mono">invariant_</span> function. Write one, then build the project.</p>
      <Button icon="layers" disabled={building} onClick={async () => void (await build())}>Build</Button>
    </Empty>
  )
  const errors = {
    seconds: whole(form.seconds, 86_400) ? undefined : '1 to 86400',
    workers: whole(form.workers, 256) ? undefined : '1 to 256',
    runs: !form.runs.trim() || whole(form.runs, 4_294_967_295) ? undefined : 'Whole number above 0',
  }
  const running = !!run?.running
  return (
    <div className="pad cmp">
      <div className="row end">
        <div className="tests-grow">
          <Field label="Campaign test">
            <Select value={target.id} disabled={running} onValue={(v) => edit({ target: v })} options={list.map((t) => ({ value: t.id, label: title(t) }))} />
          </Field>
        </div>
        <div className="cmp-number"><Field label="Time limit (s)" error={errors.seconds}><Input mono inputMode="numeric" value={form.seconds} disabled={running} onValue={(seconds) => edit({ seconds })} /></Field></div>
        <div className="cmp-number"><Field label="Run limit" error={errors.runs}><Input mono inputMode="numeric" placeholder="none" value={form.runs} disabled={running} onValue={(runs) => edit({ runs })} /></Field></div>
        <div className="cmp-number"><Field label="Workers" error={errors.workers}><Input mono inputMode="numeric" value={form.workers} disabled={running} onValue={(workers) => edit({ workers })} /></Field></div>
        <Check checked={configured || form.corpus} onValue={(corpus) => !running && !configured && edit({ corpus })}>{configured ? 'Keeps a corpus (foundry.toml)' : 'Keep a corpus'}</Check>
        {running
          ? <Button icon="stop" disabled={run.stopping} onClick={stopCampaign}>{run.stopping ? 'Stopping…' : 'Stop'}</Button>
          : <Button kind="primary" icon="play" disabled={busy || Object.values(errors).some(Boolean)} onClick={() => void startCampaign(target)}>Run campaign</Button>}
      </div>
      {!run && <p className="muted cmp-text">The campaign ends at the time limit, or earlier once the run limit is reached or everything it checks has broken. With a corpus, forge keeps the inputs that reached new code and builds new ones from them, this time and the next, without any change to foundry.toml. One worker gives one consistent set of figures.</p>}
      {run && run.target.id !== target.id && <p className="muted">The progress below belongs to {title(run.target)}.</p>}
      {run && <Progress run={run} />}
      <Saved target={target} disabled={running} />
      <CorpusList target={target} disabled={running || busy} />
    </div>
  )
}

function Progress({ run }: { run: CampaignRun }) {
  const job = useStore((s) => s.jobs.findLast(campaignJob(run.after)))
  const lines = run.running ? job?.lines : run.lines
  const { samples, failures } = useMemo(() => readProgress(lines ?? [], run.started), [lines, run.started])
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!run.running) return
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [run.running])
  const last = samples.at(-1)
  const chart = (title: string, value: (s: Sample) => number | undefined) => {
    const points = samples.flatMap((s): [number, number][] => (value(s) === undefined ? [] : [[s.at, value(s)!]]))
    return points.length > 0 && (
      <div className="cmp-chart">
        <LineChart height={150} series={[{ name: title, slot: 0, points }]} x={(v) => `${Math.round(v)} s`} y={compact} yLabel={title} yMin={0} />
      </div>
    )
  }
  return (
    <Section title="Progress">
      <div role="status" className="row">
        {run.running && <span className="spinner" />}
        <span>
          {run.running ? `Running ${title(run.target)}: ${Math.floor(Math.max(0, now / 1000 - run.started))} s of at most ${run.seconds} s, compiling included.`
            : run.stopped ? 'Stopped. Forge gives no totals for a campaign that is stopped; saved failures and corpus entries stay.'
              : run.error ? 'The campaign did not run.' : 'Campaign finished.'}
        </span>
      </div>
      {run.error && <ErrorBox error={run.error.message} detail={run.error.detail} />}
      {failures.map((f) => <Failed key={`${f.invariant}${f.at}`} f={f} />)}
      {last ? (
        <>
          <Stats>
            <Stat label="Edges covered" value={int(last.edges)} />
            {run.corpus && <Stat label="Corpus entries in use" value={int(last.corpus)} />}
            {last.calls !== undefined && <Stat label="Calls so far" value={int(last.calls)} />}
            <Stat label="Last report" value={`${last.at} s`} />
          </Stats>
          <div className="cmp-charts">
            {chart('Edges covered', (s) => s.edges)}
            {run.corpus && chart('Corpus entries in use', (s) => s.corpus)}
            {chart('Calls executed', (s) => s.calls)}
          </div>
          <p className="muted cmp-text">
            Forge reports every five seconds. Edges are jumps between opcodes, not source lines; for line coverage use the Coverage panel.
            {(last.workers ?? 1) > 1 && ' Each report comes from one of the workers, so edges and corpus can go down between them.'}
          </p>
        </>
      ) : <p className="muted">{run.running ? 'Waiting for forge’s first report, five seconds into the campaign.' : 'Forge reported no figures: it reports every five seconds, and this campaign was shorter.'}</p>}
      {run.result && <Outcome run={run} />}
    </Section>
  )
}

const Failed = ({ f }: { f: Broken }) => <div className="row"><Badge tone="critical">Broken</Badge><span className="mono tests-wrap">{f.invariant}</span><span className="muted tests-wrap">at {f.at} s: {f.reason}</span></div>

function Outcome({ run }: { run: CampaignRun }) {
  const found = useMemo(() => allTests(parseResult(run.result!)), [run.result])
  if (!found.length) return <Note tone="warning">Forge ran no test. Build the project again if you renamed it.</Note>
  return <>{found.map((t) => <Totals key={t.id} test={t} run={run} />)}</>
}

function Totals({ test: t, run }: { test: Test; run: CampaignRun }) {
  const example = t.counterexample
  const seed = example?.calls[0]?.fuzz_seed
  const step = () => debug({ kind: 'test', name: t.name, labels: labels(example?.calls ?? []), opts: { ...run.opts, fuzzSeed: seed ?? run.opts.fuzzSeed, ...exactly(t) } })
  return (
    <div className="stack">
      <div className="row"><StatusBadge as={shownAs(t)} /><b className="mono tests-wrap">{t.name}</b><span className="muted">{msText(t.ms)}</span></div>
      {t.reason && <ErrorBox error={t.reason} />}
      <UntestedNote test={t} />
      <Stats>
        <Stat label="Runs" value={int(t.runs ?? 0)} />
        {t.calls !== undefined && <Stat label="Calls" value={int(t.calls)} />}
        {t.reverts !== undefined && <Stat label="Reverted calls" value={int(t.reverts)} />}
      </Stats>
      {example && (
        <>
          {example.sequence ? <Sequence calls={example.calls} /> : <div className="output sym-args">{t.fn}({example.calls[0].args ?? example.calls[0].calldata})</div>}
          <div className="row">
            <Button small icon="bug" onClick={step}>Debug opcodes</Button>
            <Button small icon="copy" onClick={() => copy(regressionTest(t, seed))}>Copy as regression test</Button>
          </div>
        </>
      )}
    </div>
  )
}

/** Failures forge saved earlier change what the next run does, so they are shown. */
function Saved({ target, disabled }: { target: Target; disabled: boolean }) {
  const saved = useCampaigns((s) => (s.corpus?.id === target.id ? s.corpus.data?.saved : undefined))
  if (!saved?.length) return null
  return (
    <Note tone="warning">
      <b>Forge has saved a failure of this {target.kind === 'fuzz' ? 'test' : 'contract'}.</b> Every later run of it, here and under Run tests, tries that input first and does not search while it still fails.
      <div className="mono muted tests-wrap">{saved.join(', ')}</div>
      <div className="row"><Button small icon="trash" disabled={disabled} onClick={async () => { await forgetFailures(target); await loadCorpus(target) }}>Forget saved failures</Button></div>
    </Note>
  )
}

function CorpusList({ target, disabled: busy }: { target: Target; disabled: boolean }) {
  const corpus = useCampaigns((s) => (s.corpus?.id === target.id ? s.corpus : undefined))
  const [shown, setShown] = useState(PAGE)
  const [open, setOpen] = useState<string>()
  const [asking, setAsking] = useState(false)
  const [compacting, setCompacting] = useState(false)
  // Forge reads the corpus then, and what it keeps takes its place.
  const disabled = busy || compacting
  useEffect(() => { setShown(PAGE); setOpen(undefined) }, [target.id])
  const data = corpus?.data
  const compactCorpus = async () => {
    setCompacting(true)
    try {
      const r = await minimiseCorpus(target)
      toast('info', `Kept ${r.after} of ${r.before} entries`)
    } finally {
      setCompacting(false)
    }
  }
  return (
    <Section
      title={data ? `Corpus: ${int(data.total)} ${data.total === 1 ? 'entry' : 'entries'}` : 'Corpus'}
      actions={<div className="row">
        <Button small icon="refresh" disabled={corpus?.loading} onClick={() => loadCorpus(target)}>Refresh</Button>
        <Button small disabled={disabled || !data?.total} title="Keep only the entries that add coverage (forge fuzz cmin)" onClick={compactCorpus}>Minimise corpus</Button>
        <Button small icon="trash" disabled={disabled || !data?.total} onClick={() => setAsking(true)}>Delete corpus</Button>
      </div>}
    >
      {corpus?.loading && <div className="row muted"><span className="spinner" />Reading the corpus…</div>}
      {corpus?.error && <ErrorBox error={corpus.error.message} detail={corpus.error.detail} />}
      {data && (
        <p className="muted cmp-text">
          {data.total ? `${target.kind === 'invariant' ? 'Call sequences' : 'Inputs'} that reached code no earlier one did, kept in ` : 'Nothing kept yet. Run a campaign with a corpus; entries go to '}
          <span className="mono tests-wrap">{data.dir}</span>{data.configured ? ', as foundry.toml says. forge clean and a forced build delete it.' : '.'}
          {data.total > data.entries.length && ` The first ${int(data.entries.length)} are listed.`}
        </p>
      )}
      {!!data?.entries.length && (
        <ul className="cmp-entries">
          {data.entries.slice(0, shown).map((e, i) => <EntryRow key={e.path} n={i + 1} entry={e} target={target} disabled={disabled} open={open === e.path} onToggle={() => setOpen(open === e.path ? undefined : e.path)} />)}
        </ul>
      )}
      {!!data && data.entries.length > shown && <Button small onClick={() => setShown(shown + PAGE * 2)}>Show more</Button>}
      {asking && (
        <Modal title="Delete this corpus?" onClose={() => setAsking(false)} footer={<><Button onClick={() => setAsking(false)}>Keep it</Button><Button kind="primary" onClick={async () => { setAsking(false); await clearCorpus(target) }}>Delete</Button></>}>
          <p>The {int(data?.total ?? 0)} entries of {target.contract}{target.kind === 'fuzz' && `.${target.fn}`} are removed, with their minimised copies. The next campaign starts from nothing.</p>
        </Modal>
      )}
    </Section>
  )
}

const callName = (c: Call) => `${c.func_name ?? c.calldata.slice(0, 10)}(${c.args ?? ''})`
const summary = (e: Entry) => entryCalls(e).slice(0, 6).map(callName).join(' → ') + (e.sequence.length > 6 ? ' → …' : '')

function EntryRow({ n, entry, target, disabled, open, onToggle }: { n: number; entry: Entry; target: Target; disabled: boolean; open: boolean; onToggle: () => void }) {
  const replayed = useCampaigns((s) => s.replays[entry.path])
  const shorter = useCampaigns((s) => s.minimised[entry.path])
  return (
    <li>
      <button type="button" className={cx('cmp-entry', open && 'on')} aria-expanded={open} onClick={onToggle}>
        <span className="tests-no">{n}</span>
        <span className="mono ellipsis">{summary(entry)}</span>
        <span className="muted nowrap">{entry.sequence.length} {entry.sequence.length === 1 ? 'call' : 'calls'}</span>
      </button>
      {open && (
        <div className="cmp-open stack">
          <Actions entry={entry} path={entry.path} target={target} disabled={disabled} replayed={replayed} minimise />
          <Sequence calls={entryCalls(entry)} />
          {shorter && (
            <div className="cmp-shorter stack">
              <b>Minimised: {shorter.sequence.length} of {entry.sequence.length} calls</b>
              <Shorter entry={shorter} target={target} disabled={disabled} />
            </div>
          )}
        </div>
      )}
    </li>
  )
}

function Shorter({ entry, target, disabled }: { entry: Entry; target: Target; disabled: boolean }) {
  const replayed = useCampaigns((s) => s.replays[entry.path])
  return <><Actions entry={entry} path={entry.path} target={target} disabled={disabled} replayed={replayed} /><Sequence calls={entryCalls(entry)} /></>
}

function Actions({ entry, path, target, disabled, replayed, minimise }: { entry: Entry; path: string; target: Target; disabled: boolean; replayed?: { status: string; reason?: string | null }; minimise?: boolean }) {
  const step = () => {
    const f = replayFile(target, entry)
    const { matchTest: _t, matchContract: _c, matchPath: _p, kind: _k, contract: _n, test: _e, ...conditions } = request(target)
    debug({
      kind: 'test', name: `corpus entry of ${title(target)}`, labels: labels(entryCalls(entry)),
      opts: { ...conditions, matchPath: f.path, matchContract: '^StudioReplay$', matchTest: `^${f.test}\\(`, replay: { path: f.path, code: f.code } },
    })
  }
  return (
    <>
      <div className="row">
        <Button small icon="play" disabled={disabled} title="Run the test with just this entry (forge fuzz replay)" onClick={() => replayEntry(target, path)}>Replay</Button>
        {minimise && <Button small disabled={disabled} title="Find the shortest sequence that does the same (forge fuzz tmin)" onClick={() => minimiseEntry(target, path)}>Minimise</Button>}
        <Button small icon="bug" disabled={disabled} title={`Step through it in a temporary test, ${replayFile(target, entry).path}`} onClick={step}>Debug opcodes</Button>
        <Button small icon="copy" onClick={() => copy(entryTest(target, entry))}>Copy as regression test</Button>
      </div>
      {replayed && (
        <div className="row" role="status">
          <Badge tone={replayed.status === 'Success' ? 'good' : 'critical'}>{replayed.status === 'Success' ? 'Holds' : 'Fails'}</Badge>
          <span className="muted tests-wrap">{replayed.status === 'Success' ? 'Replayed: the test holds with this entry.' : replayed.reason?.replace(/^[\s\S]*failed during replay: /, '')}</span>
        </div>
      )}
    </>
  )
}

