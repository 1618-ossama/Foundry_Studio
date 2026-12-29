import { useEffect, useMemo, useState } from 'react'
import { useWidth } from '../components/charts'
import { Badge, Button, cx, Empty, ErrorBox, Field, Note, Section, Select, Split } from '../components/ui'
import { dateTime } from '../lib/format'
import { debug, openFile, useStore } from '../store'
import { call } from '../backend'
import { bases, bySeverity, mismatch, severity, undecided, type Base, type Issue } from './audit-model'
import { inline, Place, SeverityBadge, STATUS, StatusBadge, Text } from './audit-parts'
import { addIssue, change, patchIssue, record, runProof, useAudit, writeProof } from './audit-state'
import { useScan } from './scan-state'
import { keyOf, ScanDetail, SEVERITY as SCANNED } from './sec-finding'
import type { Finding as Scanned } from './sec-merge'

const options = <T extends string>(o: Record<T, string>) => Object.entries(o).map(([value, label]) => ({ value, label: label as string }))
const LEVEL = { high: 'High', medium: 'Medium', low: 'Low' }

export function Findings() {
  const audit = useAudit((s) => s.audit!)
  const selected = useAudit((s) => s.selected)
  const sources = useAudit((s) => s.sources)
  const { findings: scanned, busy } = useScan()
  const [ref, width] = useWidth()
  const { issues } = audit
  const sorted = useMemo(() => bySeverity(issues), [issues])
  const real = sorted.filter((i) => i.status !== 'rejected'), aside = sorted.filter((i) => i.status === 'rejected')
  const left = useMemo(() => undecided(audit, scanned), [audit, scanned])
  const report = left.find((f) => keyOf(f) === selected)
  const picked = report ? undefined : issues.find((i) => i.id === selected) ?? real[0]
  const shown = report ?? (picked ? undefined : left[0])
  const issue = picked ?? (shown ? undefined : aside[0])
  const narrow = width < 760
  const pick = (selected: string) => useAudit.setState({ selected })
  const add = <Button icon="plus" kind={issues.length ? undefined : 'primary'} onClick={() => addIssue({}, false)}>New finding</Button>
  /** What is no flaw needs no further look, so the next one comes up. */
  const decide = async (f: Scanned, status: 'open' | 'rejected') => {
    const next = left[left.indexOf(f) + 1] ?? left[left.indexOf(f) - 1]
    const id = await record(f, status, false)
    if (id && status === 'rejected' && next) pick(keyOf(next))
  }
  const item = (i: Issue) => {
    const wrong = mismatch(i, sources)
    return (
      <button key={i.id} type="button" className={cx('aud-item', i === issue && 'on')} aria-pressed={i === issue} onClick={() => pick(i.id)}>
        <SeverityBadge of={severity(i)} /><span>{i.id} {i.title ? inline(i.title) : <span className="muted">Untitled</span>}</span><StatusBadge of={i.status} />
        {wrong && <span className="full bad">{wrong}</span>}
      </button>
    )
  }
  // The wrapper is always there: its width is observed.
  return (
    <div className="fill" ref={ref}>
      {!issue && !shown ? (
        <Empty icon="shield" title="No findings yet">
          <p>Write one yourself, or use <b>Add to audit</b> on a result in Security or Tests.{!scanned && !busy && <> What scanners report comes here as well, once you have gathered evidence.</>}</p>
          {add}
        </Empty>
      ) : (
        <>
          <div className="toolbar">{add}<span className="spacer" /><span className="muted">{issues.length} in the audit{left.length > 0 && `, ${left.length} not decided`}</span></div>
          <div className="grow">
            <Split key={String(narrow)} vertical={narrow} size={narrow ? 32 : 36}>
              <div>
                {real.map(item)}
                {left.length > 0 && (
                  <section aria-label="Reported by scanners, not decided">
                    <div className="aud-group"><b>Reported by scanners, not decided</b><span className="muted">Take each up as a finding, or say that it is no flaw.</span></div>
                    {left.map((f) => (
                      <button key={keyOf(f)} type="button" className={cx('aud-item', f === shown && 'on')} aria-pressed={f === shown} onClick={() => pick(keyOf(f))}>
                        <Badge tone={SCANNED[f.severity].tone}>{SCANNED[f.severity].word}</Badge><span>{inline(f.message)}</span><span className="mono muted">{f.file && `${f.file.split('/').pop()}:${f.line}`}</span>
                      </button>
                    ))}
                  </section>
                )}
                {aside.length > 0 && (
                  <section aria-label="Not a flaw">
                    <div className="aud-group"><b>Not a flaw</b><span className="muted">Kept here, and left out of the report.</span></div>
                    {aside.map(item)}
                  </section>
                )}
              </div>
              {issue ? <Detail key={issue.id} i={issue} /> : <ScanDetail key={keyOf(shown!)} finding={shown!} onDecide={(status) => decide(shown!, status)} />}
            </Split>
          </div>
        </>
      )}
    </div>
  )
}

function Detail({ i }: { i: Issue }) {
  const [removing, setRemoving] = useState(false)
  const set = (p: Partial<Issue>) => patchIssue(i.id, p)
  return (
    <div className="pad">
      <div className="aud-head"><h2>{i.id}</h2><SeverityBadge of={severity(i)} />{i.file && <Place file={i.file} line={i.line} />}{i.origin && <span className="muted">from {i.origin}</span>}</div>
      <Field label="Title"><Text value={i.title} maxLength={300} placeholder="What an attacker can do" onValue={(title) => set({ title })} /></Field>
      <div className="aud-fields">
        <Field label="Impact"><Select value={i.impact} onValue={(v) => set({ impact: v as Issue['impact'] })} options={options({ ...LEVEL, none: 'None, for information' })} /></Field>
        {i.impact !== 'none' && <Field label="Likelihood"><Select value={i.likelihood} onValue={(v) => set({ likelihood: v as Issue['likelihood'] })} options={options(LEVEL)} /></Field>}
        <Field label="Status"><Select value={i.status} onValue={(v) => set({ status: v as Issue['status'] })} options={Object.entries(STATUS).map(([value, s]) => ({ value, label: s.word }))} /></Field>
        <Where i={i} />
      </div>
      <Field label="Description, in Markdown"><Text rows={7} value={i.description} placeholder="What is wrong, how it is exploited, and what is lost" onValue={(description) => set({ description })} /></Field>
      <Field label="Recommendation"><Text rows={3} value={i.recommendation} placeholder="How to fix it" onValue={(recommendation) => set({ recommendation })} /></Field>
      <ProofView i={i} />
      <div className="row">
        {removing
          ? <><span>Delete {i.id} for good?</span><Button small kind="danger" onClick={() => change((a) => ({ ...a, issues: a.issues.filter((x) => x.id !== i.id) }))}>Delete</Button><Button small onClick={() => setRemoving(false)}>Keep</Button></>
          : <Button small kind="ghost" onClick={() => setRemoving(true)}>Delete finding</Button>}
      </div>
    </div>
  )
}

function Where({ i }: { i: Issue }) {
  const files = useAudit((s) => s.sources)
  const known = [...new Set([...(i.file ? [i.file] : []), ...Object.keys(files ?? {})])]
  return (
    <>
      <Field label="File"><Select value={i.file} onValue={(file) => patchIssue(i.id, { file })} options={[{ value: '', label: 'None' }, ...known]} /></Field>
      <Field label="Line"><Text inputMode="numeric" value={i.line ? String(i.line) : ''} onValue={(v) => patchIssue(i.id, { line: /^\d{1,6}$/.test(v.trim()) ? Number(v) : 0 })} /></Field>
    </>
  )
}

function ProofView({ i }: { i: Issue }) {
  const contracts = useStore((s) => s.contracts)
  const sources = useAudit((s) => s.sources)
  const [error, setError] = useState<{ message: string; detail?: string }>()
  const tests = useMemo(() => contracts.filter((c) => c.test).flatMap((c) => c.abi.flatMap((x) => (x.type === 'function' && /^test/.test(x.name) ? [{ path: c.source, contract: c.name, test: x.name }] : []))), [contracts])
  const p = i.proof, last = p?.last
  const key = (t: { path: string; contract: string; test: string }) => `${t.path}:${t.contract}.${t.test}`
  const all = p && !tests.some((t) => key(t) === key(p)) ? [p, ...tests] : tests
  const wrong = mismatch(i, sources)
  const link = (k: string) => {
    const t = all.find((x) => key(x) === k)
    patchIssue(i.id, { proof: t && { path: t.path, contract: t.contract, test: t.test, shows: 'passes' } })
  }
  const run = async () => {
    setError(undefined)
    try {
      await runProof(i.id)
    } catch (e) {
      setError({ message: (e as Error).message, detail: (e as { detail?: string }).detail })
    }
  }
  return (
    <Section title="Proof" actions={p && <div className="row"><Button small icon="edit" onClick={() => openFile(p.path)}>Open test</Button><Button small icon="bug" onClick={() => debug({ kind: 'test', name: `${p.test}()`, labels: {}, opts: { matchPath: p.path, matchContract: `^${p.contract}$`, matchTest: `^${p.test}\\(` } })}>Debug opcodes</Button><Button small icon="play" onClick={run}>Run proof</Button></div>}>
      <p className="muted aud-text">A test that shows the flaw. Run it again after a fix to show that the flaw is gone.</p>
      <div className="aud-fields">
        <Field label="Test"><Select value={p ? key(p) : ''} onValue={link} options={[{ value: '', label: 'None' }, ...all.map((t) => ({ value: key(t), label: `${t.contract}.${t.test}` }))]} /></Field>
        {p && <Field label="While the flaw exists, it"><Select value={p.shows} onValue={(v) => patchIssue(i.id, { proof: { ...p, shows: v as 'passes', last: undefined } })} options={[{ value: 'passes', label: 'passes (an exploit)' }, { value: 'fails', label: 'fails (a broken rule)' }]} /></Field>}
      </div>
      {!p && <NewProof i={i} />}
      {error && <ErrorBox error={error.message} detail={error.detail} />}
      {last && (
        <div className="stack">
          <div className="row">
            {last.reproduced === null ? <Badge tone="warning">Did not run</Badge> : last.reproduced ? <Badge tone="critical">Flaw reproduced</Badge> : <Badge tone="good">No longer reproduced</Badge>}
            <span className="muted">{dateTime(last.at)}</span>
          </div>
          {last.reason && <div className="output">{last.reason}</div>}
          {last.reproduced === false && p.shows === 'passes' && <p className="muted aud-text">The exploit test failed. Read the reason above: it should fail because the attack is stopped, not because something else in the test broke.</p>}
        </div>
      )}
      {wrong && <Note tone="warning">{wrong}</Note>}
    </Section>
  )
}

function NewProof({ i }: { i: Issue }) {
  const contracts = useStore((s) => s.contracts)
  const testDir = useStore((s) => s.project!.test)
  const [edges, setEdges] = useState<Parameters<typeof bases>[1]>([])
  const [from, setFrom] = useState('')
  useEffect(() => {
    let live = true
    void call<{ edges: Parameters<typeof bases>[1] }>('contracts.graph').then((g) => live && setEdges(g.edges), () => live && setEdges([]))
    return () => void (live = false)
  }, [contracts])
  const offered = useMemo(() => bases(contracts, edges, i.file, testDir), [contracts, edges, i.file, testDir])
  const key = (b: Base) => `${b.file}:${b.name}`
  const base = offered.find((b) => key(b) === from)
  return (
    <div className="row end">
      {offered.length > 0 && <Field label="Start from"><Select value={base ? from : ''} onValue={setFrom} options={[{ value: '', label: 'An empty test' }, ...offered.map((b) => ({ value: key(b), label: `The set-up of ${b.name}` }))]} /></Field>}
      <Button small icon="plus" onClick={async () => openFile(await writeProof(i, base))}>Write a new test</Button>
    </div>
  )
}
