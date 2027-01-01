import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { useWidth } from '../components/charts'
import { Icon } from '../components/Icon'
import { Button, Check, cx, Empty, ErrorBox, Field, Input, Note, Split, Stat, Stats, Tabs, Toolbar } from '../components/ui'
import { compact, int } from '../lib/format'
import { openPanel, openProblems, useStore, type TestRun } from '../store'
import { Campaign } from './tests-campaign'
import { Campaigns } from './tests-campaigns'
import { Detail, msText, shownAs, STATUS } from './tests-detail'
import { History } from './tests-history'
import { Fuzzers } from './tests-fuzzers'
import { MutationView } from './tests-mutation'
import { SymbolicView } from './tests-symbolic'
import { saveReport } from './report'
import { testReport } from './report-model'
import { allTests, counts, matchFor, parseResult, testedNothing, type Status, type Suite, type Test } from './tests-model'
import { CHOICES } from '../lib/upgrades'
import { cancel, fieldError, FIELDS, isBusy, resetFor, run, useTests, type View } from './tests-state'
import './Tests.css'

type Filter = 'all' | Status

export default function Tests() {
  const project = useStore((s) => s.project)
  const last = useStore((s) => s.runs.at(-1))
  const runCount = useStore((s) => s.runs.length)
  const [conditions, setConditions] = useState(false)
  const [ref, width] = useWidth()
  const { view, form, running, stopping, error, selected } = useTests()
  const busy = useTests(isBusy)
  const suites = useMemo(() => parseResult(last?.result ?? {}), [last])
  const tests = useMemo(() => allTests(suites), [suites])
  useEffect(() => resetFor(project?.root ?? null), [project])

  const failed = tests.filter((t) => t.status === 'Failure')
  const invalid = FIELDS.some((f) => fieldError(f.key, form[f.key]))
  const setView = (view: View) => useTests.setState({ view })
  const edit = (patch: Partial<typeof form>) => useTests.setState({ form: { ...form, ...patch } })
  const start = () => {
    if (invalid || busy) return
    if (view !== 'history') setView('results')
    void run(form.matchTest || form.matchContract || form.matchPath ? 'filtered' : 'all tests')
  }
  const active = [...FIELDS.filter((f) => form[f.key].trim()), ...(form.viaIr ? [1] : [])].length

  // The wrapper stays mounted so its width observer does.
  return (
    <div className="fill tests" ref={ref}>
      {!project ? (
        <Empty icon="flask" title="No project open">
          <p>Open a project or one of the samples to run its tests.</p>
          <Button kind="primary" icon="home" onClick={() => openPanel('home', 'develop')}>Choose a project</Button>
        </Empty>
      ) : (
        <>
          <form onSubmit={(e) => { e.preventDefault(); start() }}>
            <Toolbar>
              <input className="input mono tests-filter" aria-label="Test name filter (regex)" placeholder="Test filter (regex)" spellCheck={false} value={form.matchTest} onChange={(e) => edit({ matchTest: e.target.value })} />
              <input className="input mono tests-filter" aria-label="Contract filter (regex)" placeholder="Contract filter" spellCheck={false} value={form.matchContract} onChange={(e) => edit({ matchContract: e.target.value })} />
              <Button kind="ghost" icon="gear" aria-expanded={conditions} onClick={() => setConditions(!conditions)}>Conditions{active > 0 && <span className="count">{active}</span>}</Button>
              <span className="spacer" />
              {/* Other views have results of their own. */}
              {view === 'results' && <Button icon="save" disabled={busy || !last} title="Save the results of the last run in reports/" onClick={() => void saveReport('tests', testReport(last!), [last!.opts.forkUrl])}>Save…</Button>}
              <Button icon="refresh" disabled={busy || !failed.length || invalid} onClick={() => void run('rerun failed', { matchPath: undefined, ...matchFor(failed) })}>Rerun failed</Button>
              {running
                ? <Button icon="stop" disabled={stopping} onClick={cancel}>Cancel</Button>
                : <Button kind="primary" icon="play" disabled={busy || invalid} onClick={start}>Run tests</Button>}
            </Toolbar>
            {conditions && (
              <div className="tests-conditions-form">
                {FIELDS.map((f) => (
                  <Field key={f.key} label={f.label} error={fieldError(f.key, form[f.key])}>
                    <Input mono placeholder={f.placeholder} value={form[f.key]} onValue={(v) => edit({ [f.key]: v })} list={f.key === 'evmVersion' ? 'tests-evm' : undefined} />
                  </Field>
                ))}
                <datalist id="tests-evm">{CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</datalist>
                <Check checked={form.viaIr} onValue={(viaIr) => edit({ viaIr })}>Compile via IR</Check>
              </div>
            )}
            {/* Lets Enter submit from any field. */}
            <button type="submit" hidden />
          </form>
          <Tabs value={view} onValue={setView} tabs={[{ id: 'results', label: 'Results' }, { id: 'campaign', label: 'Seed sweep' }, { id: 'corpus', label: 'Campaigns' }, { id: 'symbolic', label: 'Symbolic' }, { id: 'mutation', label: 'Mutation' }, { id: 'fuzzers', label: 'Medusa and Echidna' }, { id: 'history', label: 'History', count: runCount || undefined }]} />
          {running && <div className="tests-running" role="status"><span className="spinner" />{stopping ? 'Cancelling…' : `Running ${running}: compiling and testing…`}</div>}
          {error && (
            <div className="tests-error">
              <ErrorBox error={error.compile ? 'Compilation failed, so no test ran.' : error.message} detail={error.detail ?? (error.compile ? error.message : undefined)} />
              {error.compile && <div className="row"><Button small icon="bug" onClick={() => openProblems()}>Open Problems</Button></div>}
            </div>
          )}
          {view === 'results' && !error && (
            last ? <Results suites={suites} tests={tests} narrow={width < 760} selected={selected} run={last} />
              : <div className="grow">{!running && <Empty icon="flask" title="No test run yet"><p>Run the tests in <span className="mono">{project.test}/</span> to see results, counterexamples and traces.</p></Empty>}</div>
          )}
          {view === 'corpus' && <div className="grow"><Campaigns /></div>}
          {view === 'symbolic' && <div className="grow"><SymbolicView /></div>}
          {view === 'mutation' && <div className="grow"><MutationView /></div>}
          {view === 'fuzzers' && <div className="grow"><Fuzzers /></div>}
          {view === 'campaign' && <div className="grow"><Campaign tests={tests} /></div>}
          {view === 'history' && <div className="grow"><History /></div>}
        </>
      )}
    </div>
  )
}

function Results({ suites, tests, narrow, selected, run: last }: { suites: Suite[]; tests: Test[]; narrow: boolean; selected: string | null; run: TestRun }) {
  const testDir = useStore((s) => s.project!.test)
  const [filter, setFilter] = useState<Filter>('all')
  const n = counts(tests), nothing = tests.filter(testedNothing).length
  const select = (id: string) => useTests.setState({ selected: id })
  const test = tests.find((t) => t.id === selected) ?? tests[0]

  if (!tests.length) {
    const filtered = ['matchTest', 'matchContract', 'matchPath'].some((k) => last.opts[k])
    return (
      <div className="grow">
        <Empty icon="search" title={filtered ? 'No test matches the filter' : 'This project has no tests'}>
          <p>{filtered ? 'Change or clear the filters and run again.' : <>Add functions starting with <span className="mono">test</span> or <span className="mono">invariant_</span> to a contract in <span className="mono">{testDir}/</span>.</>}</p>
          {filtered
            ? <Button onClick={() => useTests.setState((s) => ({ form: { ...s.form, matchTest: '', matchContract: '', matchPath: '' } }))}>Clear filters</Button>
            : <Button icon="folder" onClick={() => openPanel('explorer', 'develop')}>Open explorer</Button>}
        </Empty>
      </div>
    )
  }

  const tree = <Tree suites={suites} filter={filter} onFilter={setFilter} selected={test?.id} onSelect={select} />
  const detail = test && <Detail key={test.id} test={test} run={last} />
  return (
    <>
      {last.rules && <div className="tests-error"><Note tone="warning">These tests ran under the rules of {last.rules.run}, while the chain they forked has those of {last.rules.chain}: Forge goes by the project, not by the chain. Choose {last.rules.chain} as the EVM version under Conditions, or set <code className="mono">hardfork = "{last.rules.chain}"</code> in foundry.toml.</Note></div>}
      <div className="tests-overview">
        <Stats>
          <Stat label="Passed" value={int(n.Success)} sub={nothing > 0 ? `${int(nothing)} tested nothing` : undefined} />
          <Stat label="Failed" value={<b className={cx(n.Failure > 0 && 'bad')}>{int(n.Failure)}</b>} />
          <Stat label="Skipped" value={int(n.Skipped)} />
          <Stat label="Duration" value={msText(last.ms)} sub={last.label} />
        </Stats>
        <div className="tests-matrix" aria-label="One cell per test">
          {tests.map((t) => (
            <button key={t.id} type="button" className={cx('tests-cell', shownAs(t), t.id === test?.id && 'on')} title={`${t.contract}.${t.name}: ${STATUS[shownAs(t)].word}`} aria-label={`${t.contract}.${t.name}: ${STATUS[shownAs(t)].word}`} aria-pressed={t.id === test?.id} onClick={() => select(t.id)}>
              <Icon name={STATUS[shownAs(t)].icon} size={11} />
            </button>
          ))}
        </div>
      </div>
      <div className="tests-body">
        <Split key={String(narrow)} vertical={narrow} size={narrow ? 38 : 40}>
          {tree}
          {detail}
        </Split>
      </div>
    </>
  )
}

function Tree({ suites, filter, onFilter, selected, onSelect }: { suites: Suite[]; filter: Filter; onFilter: (f: Filter) => void; selected?: string; onSelect: (id: string) => void }) {
  const n = counts(allTests(suites))
  const shown = suites.map((s) => ({ ...s, tests: s.tests.filter((t) => filter === 'all' || t.status === filter) })).filter((s) => s.tests.length)
  const ids = shown.flatMap((s) => s.tests.map((t) => t.id))
  const tabStop = selected && ids.includes(selected) ? selected : ids[0]
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.tests-row')]
    const at = rows.indexOf(e.target as HTMLButtonElement)
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : step && at >= 0 ? Math.min(rows.length - 1, Math.max(0, at + step)) : -1
    if (to < 0) return
    e.preventDefault()
    rows[to].focus()
    rows[to].click()
  }
  return (
    <div className="tests-tree">
      <Tabs value={filter} onValue={onFilter} tabs={[{ id: 'all', label: 'All', count: ids.length && filter === 'all' ? ids.length : undefined }, { id: 'Failure', label: 'Failed', count: n.Failure }, { id: 'Success', label: 'Passed', count: n.Success }, { id: 'Skipped', label: 'Skipped', count: n.Skipped }]} />
      {!ids.length && <p className="pad muted">No test with this status.</p>}
      <div onKeyDown={onKey}>
        {shown.map((s) => (
          <div key={s.id} role="group" aria-label={s.contract}>
            <div className="tests-suite" title={s.id}><b>{s.contract}</b><span className="muted ellipsis">{s.path}</span><span className="muted nowrap">{msText(s.ms)}</span></div>
            {s.warnings.map((w) => <div key={w} className="note warning">{w}</div>)}
            {s.tests.map((t) => (
              <button key={t.id} type="button" className={cx('tests-row', t.id === selected && 'on')} aria-current={t.id === selected} tabIndex={t.id === tabStop ? 0 : -1} onClick={() => onSelect(t.id)}>
                <span className={cx('tests-mark', shownAs(t))} role="img" aria-label={STATUS[shownAs(t)].word} title={STATUS[shownAs(t)].word}><Icon name={STATUS[shownAs(t)].icon} size={12} /></span>
                <span className="ellipsis mono" title={t.name}>{t.name}</span>
                <span className="tests-kind">{t.kind}</span>
                <span className="tests-num">{t.kind === 'unit' ? `${compact(t.gas ?? 0)} gas` : t.kind === 'setup' ? '' : `${compact(t.runs ?? 0)} runs`}</span>
                <span className="tests-num tests-ms">{msText(t.ms)}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
