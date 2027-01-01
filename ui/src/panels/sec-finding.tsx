// Something a scanner reports, as Security and Audit show it: what it means, where it is, and what was decided.
import { useEffect, useState } from 'react'
import { call } from '../backend'
import { Code } from '../components/Code'
import { Badge, Button, Empty, ErrorBox, type Tone } from '../components/ui'
import { errText } from '../lib/format'
import { openFile, openPanel, useStore } from '../store'
import type { Decision } from './audit-model'
import { inline, StatusBadge } from './audit-parts'
import { record, useAudit } from './audit-state'
import { explained } from './sec-lints'
import { TOOL_NAMES, type Finding, type Severity } from './sec-merge'
import './Security.css'

export const SEVERITY: Record<Severity, { word: string; tone: Tone }> = {
  high: { word: 'High', tone: 'critical' }, medium: { word: 'Medium', tone: 'serious' }, low: { word: 'Low', tone: 'warning' },
  info: { word: 'Style', tone: 'neutral' }, gas: { word: 'Gas', tone: 'neutral' }, size: { word: 'Code size', tone: 'neutral' },
}
export const keyOf = (f: Finding) => `${f.file}:${f.line}:${f.column}:${f.id}`

export const showIssue = (id: string) => {
  useAudit.setState({ selected: id, tab: 'findings' })
  openPanel('audit')
}
/** Whether what was called harmless has to be looked at again, as its code has changed. */
export const asksAgain = (d?: Decision) => !!d && !d.sure && d.issue.status === 'rejected'
/** That it is in the audit, and as what. */
export const Decided = ({ of: d }: { of: Decision }) => <span className="row sec-decided"><span className="mono">{d.issue.id}</span><StatusBadge of={d.issue.status} />{asksAgain(d) && <span className="muted">before the code changed</span>}</span>

export function ScanDetail({ finding: f, decision, onDemo, onDecide }: { finding: Finding; /** What the audit says about it. */ decision?: Decision; onDemo?: (id: string) => void; /** Instead of recording it and showing the audit. */ onDecide?: (status: 'open' | 'rejected') => unknown }) {
  const fsVersion = useStore((s) => s.fsVersion)
  const [source, setSource] = useState<string>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!f.file) return
    let live = true
    call<string>('project.read', { path: f.file }).then((s) => { if (live) { setSource(s); setError(undefined) } }, (e) => live && setError(errText(e)))
    return () => { live = false }
  }, [f.file, fsVersion])
  const known = explained(f)
  const status = decision?.issue.status, again = asksAgain(decision)
  const decide = (status: 'open' | 'rejected') => (onDecide ? onDecide(status) : record(f, status))
  return (
    <div className="sec-detail">
      <div className="pad">
        <div className="row">
          <Badge tone={SEVERITY[f.severity].tone}>{SEVERITY[f.severity].word}</Badge><h3 className="mono">{f.id}</h3>
          {f.silenced && <span className="muted">silenced by the project</span>}
          <span className="spacer" />
          {known?.demo && onDemo && <Button small icon="play" onClick={() => onDemo(known.demo!)}>See it exploited</Button>}
          {decision && <Decided of={decision} />}
          {decision && status !== 'rejected' && <Button small icon="shield" onClick={() => showIssue(decision.issue.id)}>Open in audit</Button>}
          {(!decision || status === 'rejected') && <Button small icon="plus" title="Record it as a finding in this project's audit" onClick={() => decide('open')}>Add to audit</Button>}
          {(!decision || again) && <Button small title={again ? 'Say so for the code as it is now' : 'Remember in the audit that this is no flaw. It stays out of the report'} onClick={() => decide('rejected')}>{again ? 'Still not a flaw' : 'Not a flaw'}</Button>}
          {f.file && <Button small icon="edit" onClick={() => openFile(f.file!, f.line ?? 1)}>Open in editor</Button>}
        </div>
        <p>{inline(f.message)}</p>
        {known && (
          <div className="sec-why">
            <p><b>Why it matters.</b> {inline(known.why)}</p>
            <p><b>How it goes wrong.</b> {inline(known.exploit)}</p>
            <p><b>Usual fix.</b> {inline(known.fix)}</p>
          </div>
        )}
        {f.sources.map((s) => (
          <div key={s.tool} className="sec-from">
            {f.sources.length > 1 || s.tool !== 'forge lint' ? <p><b>{TOOL_NAMES[s.tool]}</b> · <span className="mono">{s.id}</span> · {SEVERITY[s.severity].word}{!s.detail && <>: {inline(s.message)}</>}</p> : null}
            {s.detail && <p className="sec-report">{inline(s.detail)}</p>}
            {s.help && <p className="muted sec-link">{s.help}</p>}
          </div>
        ))}
      </div>
      <div className="sec-source">
        {error ? <div className="pad"><ErrorBox error={`${error}. Scan again if the file was moved.`} /></div>
          : !f.file ? <Empty title="No source location"><p>The tool reports this for the project as a whole.</p></Empty>
          : source === undefined ? <Empty title="Loading…" />
          : <Code source={source} active={f.line ? { start: f.line, end: f.line } : undefined} />}
      </div>
    </div>
  )
}
