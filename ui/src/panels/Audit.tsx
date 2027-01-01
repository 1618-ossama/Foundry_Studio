import { useEffect, useMemo, useState } from 'react'
import { call } from '../backend'
import { Markdown, render } from '../components/Markdown'
import { Badge, Button, Check, cx, Empty, ErrorBox, Field, Note, Section, Select, Stat, Stats, Tabs, Toolbar, type Tone } from '../components/ui'
import { errText, int } from '../lib/format'
import { build, openPanel, toast, useStore } from '../store'
import { Findings } from './audit-findings'
import { changes, CHECKLIST, decisions, evidence, FILE, open, outside, reads, SEVERITIES, severity, silencedOf, undecided, type Answer, type Check as Topic, type Entry, type Surface } from './audit-model'
import { inline, Place, SEVERITY, Text, useSince, useVersions } from './audit-parts'
import { gaps, markdown, page, versions, type Facts } from './audit-report'
import { Reading } from './audit-reading'
import { addIssue, begin, change, gather, readCommit, record, reportFacts, useAudit } from './audit-state'
import { Changes } from './audit-versions'
import { pct, ratios } from './cov-model'
import { ownFile, useScan } from './scan-state'
import { asksAgain, Decided, showIssue } from './sec-finding'
import { TOOL_NAMES } from './sec-merge'
import { useFuzzers } from './tests-fuzzers-state'
import { useTests } from './tests-state'
import './Audit.css'

const TABS = [{ id: 'scope', label: 'Scope' }, { id: 'surface', label: 'Attack surface' }, { id: 'reading', label: 'Reading' }, { id: 'checklist', label: 'Checklist' }, { id: 'findings', label: 'Findings' }, { id: 'changes', label: 'Changes' }, { id: 'report', label: 'Report' }] as const

export default function Audit() {
  const project = useStore((s) => s.project)
  const { audit, error, loading, tab, gathering, problems, places } = useAudit()
  const all = useScan((s) => s.findings)
  const left = useMemo(() => { const u = audit && undecided(audit, all, places); return u ? u.reported.length + u.changed.length : 0 }, [audit, all, places])
  if (!project) return <Empty icon="shield" title="No project open"><p>An audit belongs to a project and is kept in its folder.</p><Button kind="primary" icon="folderOpen" onClick={() => openPanel('home', 'develop')}>Open a project</Button></Empty>
  if (loading) return <Empty title="Loading…" />
  if (error) return <div className="pad"><ErrorBox error={error} /><p className="muted">Repair the file or move it away to start a new audit.</p></div>
  if (!audit) return (
    <Empty icon="shield" title="Audit this project">
      <p>Choose what is in scope, see who can call what, work through a checklist, and record findings with a test that proves each one. It ends in a report.</p>
      <p className="muted">Everything is kept in <code>{FILE}</code> in the project, as text. Whoever gets the project gets the audit, too, unless you leave that folder out.</p>
      <Button kind="primary" icon="play" onClick={async () => { await begin(); void gather() }}>Start an audit</Button>
    </Empty>
  )
  return (
    <div className="fill">
      <Toolbar>
        <Button icon="refresh" disabled={!!gathering} onClick={() => void gather()}>Gather evidence</Button>
        {gathering ? <span className="row muted" role="status"><span className="spinner" />{gathering}…</span> : <span className="muted">Reads the contracts, runs <code>forge lint</code> and measures coverage.</span>}
      </Toolbar>
      <Tabs value={tab} onValue={(tab) => useAudit.setState({ tab })} tabs={TABS.map((t) => ({ ...t, count: t.id === 'findings' ? audit.issues.length + left : t.id === 'scope' ? audit.scope.length : t.id === 'reading' ? audit.remarks.length || undefined : undefined }))} />
      {problems.length > 0 && <div className="pad">{problems.map((p) => <ErrorBox key={p} error={p} />)}</div>}
      <div className="grow">
        {tab === 'scope' ? <Scope /> : tab === 'surface' ? <SurfaceView /> : tab === 'reading' ? <Reading /> : tab === 'changes' ? <Changes /> : tab === 'checklist' ? <Checklist /> : tab === 'findings' ? <Findings /> : <Report />}
      </div>
    </div>
  )
}

const NeedsEvidence = () => {
  const gathering = useAudit((s) => !!s.gathering)
  return <Empty icon="search" title="Nothing read yet"><p>Read the project’s contracts first. They have to compile.</p><div className="row"><Button kind="primary" disabled={gathering} onClick={() => void gather()}>Gather evidence</Button></div></Empty>
}

function Scope() {
  const audit = useAudit((s) => s.audit!)
  const surface = useAudit((s) => s.surface)
  const coverage = useAudit((s) => s.coverage)
  const mutation = useTests((s) => s.mutation)
  const building = useStore((s) => s.building)
  if (!surface) return <NeedsEvidence />
  if (!surface.length) return <Empty icon="search" title="No contracts found"><p>Only what has been built can be read.</p><Button icon="layers" disabled={building} onClick={async () => { if (await build()) await gather() }}>Build</Button></Empty>
  const known = new Set(surface.map((c) => c.id)), gone = audit.scope.filter((id) => !known.has(id))
  const toggle = (id: string, on: boolean) => change((a) => ({ ...a, scope: on ? [...a.scope, id].sort() : a.scope.filter((x) => x !== id) }))
  const chosen = surface.filter((c) => audit.scope.includes(c.id))
  const covered = (c: Surface) => { const f = coverage?.find((x) => x.file === c.file); return f ? pct(ratios([f]).lines) : '—' }
  const caught = (c: Surface) => (mutation?.result && mutation.file === c.file ? `${mutation.result.summary.mutation_score.toFixed(0)}%` : '—')
  return (
    <div className="pad">
      <Stats>
        <Stat label="Contracts in scope" value={`${chosen.length} of ${surface.length}`} />
        <Stat label="Lines of code" value={int(chosen.reduce((n, c) => n + c.lines, 0))} />
        <Stat label="Entry points" value={int(chosen.reduce((n, c) => n + c.entries.length, 0))} />
        <Stat label="Anyone can change state" value={int(chosen.reduce((n, c) => n + c.entries.filter(open).length, 0))} sub="functions without a caller check" />
      </Stats>
      <div className="row"><Button small onClick={() => change((a) => ({ ...a, scope: surface.map((c) => c.id).sort() }))}>Select all</Button><Button small kind="ghost" onClick={() => change((a) => ({ ...a, scope: [] }))}>Select none</Button></div>
      <div className="aud-scroll">
        <table className="table aud-table">
          <thead><tr><th>Contract</th><th>File</th><th className="num">Lines</th><th className="num">Entry points</th><th className="num">Open to anyone</th><th className="num">Coverage</th><th className="num">Mutants caught</th></tr></thead>
          <tbody>{surface.map((c) => (
            <tr key={c.id}>
              <td><Check checked={audit.scope.includes(c.id)} onValue={(on) => toggle(c.id, on)}><span className="mono">{c.name}</span></Check>{c.kind !== 'contract' && <span className="muted"> {c.kind}</span>}</td>
              <td><Place file={c.file} line={c.line} /></td><td className="num">{int(c.lines)}</td><td className="num">{int(c.entries.length)}</td><td className="num">{int(c.entries.filter(open).length)}</td><td className="num">{covered(c)}</td><td className="num">{caught(c)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {gone.length > 0 && <Note tone="warning">In scope but no longer built: {gone.join(', ')}. <Button small onClick={() => change((a) => ({ ...a, scope: a.scope.filter((id) => known.has(id)) }))}>Remove</Button></Note>}
      <Version />
      <Section title="Notes and assumptions">
        <p className="muted aud-text">What the contracts should do, who is trusted, what is out of scope. This becomes part of the report.</p>
        <Text rows={6} aria-label="Notes and assumptions" value={audit.notes} onValue={(notes) => change((a) => ({ ...a, notes }))} />
      </Section>
    </div>
  )
}

function Version() {
  const noted = useAudit((s) => s.audit!.commit), commit = useAudit((s) => s.commit)
  const files = useStore((s) => s.fsVersion)
  useEffect(() => void readCommit(), [files])
  const set = (commit: string) => change((a) => ({ ...a, commit }))
  return (
    <Section title="Version under review">
      <div className="row end"><div className="aud-wide"><Field label="Commit, tag or any other name"><Text mono value={noted} maxLength={200} placeholder="None" onValue={(v) => set(v.trim())} /></Field></div>{commit && commit !== noted && <Button onClick={() => set(commit)}>{noted ? 'Use' : 'Use the one checked out,'} {commit.slice(0, 12)}</Button>}</div>
      {commit && noted && /^[0-9a-f]{7,64}$/.test(noted) && !commit.startsWith(noted) && <Note tone="warning">Another commit is checked out now: <code>{commit.slice(0, 12)}</code>. The tab Changes shows what is different from a version that you keep.</Note>}
    </Section>
  )
}

type Filter = 'open' | 'changing' | 'all'
const FLAGS: Record<string, string> = { assembly: 'contains assembly, of which only calls and storage writes are shown', callInLoop: 'calls out in a loop', selfdestruct: 'can self-destruct', incomplete: 'too large to be followed completely' }

function SurfaceView() {
  const surface = useAudit((s) => s.surface)
  const scope = useAudit((s) => s.audit!.scope)
  const [filter, setFilter] = useState<Filter>('open')
  if (!surface) return <NeedsEvidence />
  const contracts = surface.filter((c) => scope.includes(c.id))
  if (!contracts.length) return <Empty icon="search" title="No contract in scope"><Button onClick={() => useAudit.setState({ tab: 'scope' })}>Choose contracts</Button></Empty>
  const show = (e: Entry) => (filter === 'all' ? true : filter === 'changing' ? changes(e) : open(e))
  return (
    <div>
      <Tabs value={filter} onValue={setFilter} tabs={[{ id: 'open', label: 'Anyone can change state' }, { id: 'changing', label: 'All that change state' }, { id: 'all', label: 'Everything' }]} />
      <div className="pad"><p className="muted aud-text">Read from the code, following internal calls and modifiers. <b>Caller checked</b> means that a condition lets only certain accounts in; whether they are the right ones is for you to judge. <b>Depends on the caller</b> means that others can get past it in some cases. <b>Relies on</b> names other contracts whose answer is taken for true, such as a price.</p></div>
      {contracts.map((c) => {
        const entries = c.entries.filter(show)
        return (
          <section key={c.id} aria-label={c.name}>
            <div className="aud-group"><b>{c.name}</b><Place file={c.file} line={c.line} /><span className="muted">{entries.length} of {c.entries.length} functions</span></div>
            {entries.map((e) => <EntryView key={e.signature} e={e} c={c} />)}
            {!entries.length && <p className="pad muted">None.</p>}
          </section>
        )
      })}
    </div>
  )
}

const who = (e: Entry): { tone: Tone; word: string } => {
  const has = (how: Entry['guards'][number]['how']) => e.guards.some((g) => g.how === how)
  return has('origin') ? { tone: 'critical', word: 'Checks tx.origin' } : has('caller') ? { tone: 'good', word: 'Caller checked' }
    : has('partly') ? { tone: 'warning', word: 'Depends on the caller' } : has('own') ? { tone: 'warning', word: 'Anyone, for themselves' } : { tone: 'warning', word: 'Anyone' }
}

function EntryView({ e, c }: { e: Entry; c: Surface }) {
  const calls = outside(e), asked = reads(e)
  return (
    <div className="aud-entry" data-entry={`${c.name}.${e.signature}`}>
      <div className="row">
        <Place file={e.file} line={e.line} /><b className="mono">{e.signature}</b>
        {e.mutability !== 'nonpayable' && <span className="muted">{e.mutability}</span>}
        {e.declaredIn !== c.name && <span className="muted">inherited from {e.declaredIn}</span>}
        {changes(e) && <Badge tone={who(e).tone}>{who(e).word}</Badge>}
        {e.lateWrites.length > 0 && <Badge tone="serious">Writes after a call</Badge>}
        <span className="spacer" />
        <Button small kind="ghost" icon="plus" title="Record a finding about this function" onClick={() => addIssue({ file: e.file, line: e.line, title: `${c.name}.${e.signature.split('(')[0]}: ` }, false)}>Finding</Button>
      </div>
      {e.modifiers.length > 0 && <div className="aud-fact"><span>Modifiers</span><code>{e.modifiers.join(' ')}</code></div>}
      {e.guards.length > 0 && <div className="aud-fact"><span>Checks</span><span>{e.guards.map((g) => <div key={g.text}><code>{g.text}</code>{g.means && <> <span className="muted">which asks</span> <code>{g.means}</code></>}</div>)}</span></div>}
      {e.writes.length > 0 && <div className="aud-fact"><span>Writes</span><code>{e.writes.map((w) => `${w.name}${e.lateWrites.includes(w.name) ? ' (after a call)' : ''}`).join(', ')}</code></div>}
      {calls.length > 0 && <div className="aud-fact"><span>Calls</span><span>{calls.map((x, n) => <div key={n}><code>{[x.to, x.name || x.kind].filter(Boolean).join('.')}</code>{x.kind === 'delegatecall' && ' runs code of another address on this storage'}{x.value && ' with ether'} <span className="muted">{x.file === e.file ? 'line' : `${x.file.split('/').pop()}, line`} {x.line}</span></div>)}</span></div>}
      {asked.length > 0 && <div className="aud-fact"><span>Relies on</span><span>{asked.map((x, n) => <div key={n}><code>{[x.to, x.name].filter(Boolean).join('.')}</code> <span className="muted">{x.file === e.file ? 'line ' : `${x.file.split('/').pop()}, line `}{x.line}</span></div>)}</span></div>}
      {e.flags.some((f) => FLAGS[f]) && <div className="aud-fact"><span>Note</span><span>{e.flags.filter((f) => FLAGS[f]).map((f) => FLAGS[f]).join('; ')}</span></div>}
    </div>
  )
}

const ANSWERS: { value: Answer; label: string }[] = [{ value: 'todo', label: 'Not checked' }, { value: 'ok', label: 'No problem found' }, { value: 'issue', label: 'Problem found' }, { value: 'na', label: 'Does not apply' }]

function Checklist() {
  const audit = useAudit((s) => s.audit!)
  const done = CHECKLIST.filter((c) => (audit.checklist[c.id]?.answer ?? 'todo') !== 'todo').length
  return (
    <div>
      <p className="pad muted aud-text">{done} of {CHECKLIST.length} topics checked. The evidence shows where to look. That nothing is listed does not mean that nothing is wrong.</p>
      {CHECKLIST.map((c) => <TopicView key={c.id} c={c} />)}
    </div>
  )
}

function TopicView({ c }: { c: Topic }) {
  const audit = useAudit((s) => s.audit!)
  const surface = useAudit((s) => s.surface), all = useScan((s) => s.findings)
  const { scanned, places } = useMemo(() => evidence(c, audit, surface, all), [c, audit, surface, all])
  const known = useMemo(() => decisions(audit.issues, all ?? []), [audit.issues, all])
  const state = scanned.map((f) => ({ f, decision: known.get(f) }))
  const count = state.filter((x) => x.decision?.issue.status !== 'rejected' || asksAgain(x.decision)).length
  const { answer, note } = audit.checklist[c.id] ?? { answer: 'todo', note: '' }
  const set = (p: Partial<{ answer: Answer; note: string }>) => change((a) => ({ ...a, checklist: { ...a.checklist, [c.id]: { answer, note, ...p } } }))
  return (
    <section className="aud-check" data-topic={c.id}>
      <header><h3>{c.title}</h3>{count > 0 && <Badge tone="serious">{count} scanner {count === 1 ? 'finding' : 'findings'}</Badge>}<div className="aud-answer"><Select aria-label={`Result for ${c.title}`} value={answer} onValue={(v) => set({ answer: v as Answer })} options={ANSWERS} /></div></header>
      <ul className="aud-text">{c.ask.map((q) => <li key={q}>{q}</li>)}</ul>
      {state.map(({ f, decision }, n) => (
        <div key={n} className="row">
          <Place file={f.file!} line={f.line ?? 1} /><span>{inline(f.message)}</span><span className="muted mono">{f.id}</span>
          {f.silenced && !decision && <span className="muted">silenced by the project</span>}
          {decision && <button type="button" className="aud-link" onClick={() => showIssue(decision.issue.id)}><Decided of={decision} /></button>}
          {(!decision || asksAgain(decision)) && <><Button small kind="ghost" icon="plus" onClick={() => record(f, 'open', false)}>Finding</Button><Button small kind="ghost" onClick={() => record(f, 'rejected', false)}>{decision ? 'Still not a flaw' : 'Not a flaw'}</Button></>}
        </div>
      ))}
      {places.length > 0 && <div>Functions in scope that {c.looking} ({places.length}): {places.slice(0, 12).map((p, n) => <span key={n}>{n > 0 && ', '}<span className="mono">{p.contract}.{p.entry.signature.split('(')[0]}</span></span>)}{places.length > 12 && ` and ${places.length - 12} more`}.</div>}
      <Text aria-label={`Notes on ${c.title}`} placeholder="What you looked at, and why it is fine or not" value={note} onValue={(note) => set({ note })} />
    </section>
  )
}

function Report() {
  const audit = useAudit((s) => s.audit!)
  const { sources, coverage, places, texts } = useAudit()
  const since = useSince(), unread = useVersions()
  const { lint, external, findings } = useScan()
  const left = useMemo(() => undecided(audit, findings, places), [audit, findings, places])
  const mutation = useTests((s) => s.mutation?.result), symbolic = useTests((s) => s.symbolic?.result)
  const contracts = useStore((s) => s.contracts)
  const fuzzed = useFuzzers((s) => (s.run?.result ? s.run.request.tool : undefined))
  const [facts, setFacts] = useState<Facts>()
  const [error, setError] = useState<string>()
  // Only a .sol file is put into the report: the audit's file may come from anyone and name another.
  const proofs = [...new Set(audit.issues.flatMap((i) => (i.status !== 'rejected' && i.proof?.path.endsWith('.sol') ? [i.proof.path] : [])))].sort()
  const used = ['slither', 'medusa', 'echidna'].filter((t) => t in external || t === fuzzed || audit.issues.some((i) => i.origin?.startsWith(`${t}:`)))
  const asked = JSON.stringify([proofs, used])
  useEffect(() => {
    let live = true
    setError(undefined)
    reportFacts(proofs, used).then((f) => live && setFacts(f), (e) => live && setError(errText(e)))
    return () => void (live = false)
  }, [asked, sources, contracts])
  const scanner = (tool: string) => {
    const n = silencedOf(tool, audit, findings), hidden = tool === 'forge lint' ? lint?.unread : 0
    return `${TOOL_NAMES[tool] ?? tool}, for known patterns${n ? `. The project keeps it from reporting ${n} ${n === 1 ? 'thing' : 'things'} in scope, which ${n === 1 ? 'was' : 'were'} looked up as well` : ''}${hidden ? `. What ${hidden} ${hidden === 1 ? 'comment' : 'comments'} in the code keep it from reporting is not known` : ''}`
  }
  const text = useMemo(() => markdown(audit, {
    sources: sources ?? {}, now: Date.now(), proofs: facts?.proofs, places, texts, since,
    tools: [lint && scanner('forge lint'), ...Object.keys(external).map(scanner), coverage && `forge coverage: ${pct(ratios(coverage.filter((f) => audit.scope.some((id) => id.startsWith(`${f.file}:`)))).lines)} of the lines in scope`, mutation && `forge mutation testing: ${mutation.summary.killed} of ${mutation.summary.total} changes caught`, symbolic && 'forge symbolic testing', ...(facts ? versions(facts) : [])].filter((x): x is string => !!x),
  }), [audit, sources, places, texts, since, lint, external, findings, coverage, mutation, symbolic, facts])
  const missing = gaps(audit, { sources, places, texts, since, undecided: left.reported.length, changed: left.changed.length, silenced: left.silenced.length })
  const save = async (path: string, as: (md: string, title: string) => string) => {
    // What is handed on goes without remote URLs, keys and the home folder.
    const { texts: [md, title] } = await call<{ texts: string[] }>('report.clean', { root: useStore.getState().project!.root, texts: [text, audit.title] })
    await call('project.write', { path, content: as(md, title) })
    ownFile()
    toast('info', `Written to ${path}`)
  }
  const real = audit.issues.filter((i) => i.status !== 'rejected')
  return (
    <div className="pad">
      <Stats>{SEVERITIES.map((s) => { const n = real.filter((i) => severity(i) === s).length; return <Stat key={s} label={SEVERITY[s].word} value={<b className={cx(n > 0 && ['critical', 'high'].includes(s) && 'bad')}>{n}</b>} /> })}</Stats>
      {missing.length > 0 && <Note tone="warning"><b>Before you hand it over</b><ul>{missing.map((m) => <li key={m}>{m}</li>)}</ul></Note>}
      {!sources && <Note>The report names the exact files only after <b>Gather evidence</b>.</Note>}
      <div className="aud-fields"><Field label="Title of the report"><Text value={audit.title} maxLength={200} onValue={(title) => change((a) => ({ ...a, title }))} /></Field></div>
      <div className="row">
        <Button kind="primary" icon="save" disabled={!facts} onClick={() => save('audit/report.md', (md) => md)}>Save as Markdown</Button>
        <Button icon="save" disabled={!facts} onClick={() => save('audit/report.html', (md, title) => page(title, render(md)))}>Save as HTML</Button>
        <span className="muted">To get a PDF, open the HTML file in a browser and print it.</span>
      </div>
      {(error ?? unread) && <ErrorBox error={`The report cannot be completed: ${error ?? unread}`} />}
      <div className="aud-preview"><Markdown text={text} /></div>
    </div>
  )
}
