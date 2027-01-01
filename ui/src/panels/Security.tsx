import { useEffect, useMemo, useRef, useState } from 'react'
import { useWidth } from '../components/charts'
import { Code } from '../components/Code'
import { Badge, Button, cx, Empty, ErrorBox, Field, Note, Section, Slider, Split, Stat, Stats, Tabs, Toolbar } from '../components/ui'
import { errText, int } from '../lib/format'
import { labContract, labDeclaration, openPanel, openProblems, openTx, useStore } from '../store'
import { decisions } from './audit-model'
import { inline, useShort } from './audit-parts'
import { useAudit } from './audit-state'
import { scan, useScan } from './scan-state'
import { Analysers } from './sec-analysers'
import { DEMOS, type Demo, type Side } from './sec-demos'
import { asksAgain, Decided, keyOf, ScanDetail, SEVERITY } from './sec-finding'
import { TOOL_NAMES, type Finding, type Severity } from './sec-merge'
import './Security.css'

const RISKS: Severity[] = ['high', 'medium', 'low']
type Tab = 'findings' | 'demos'

export default function Security() {
  const project = useStore((s) => s.project)
  const [tab, setTab] = useState<Tab>('findings')
  const [demo, setDemo] = useState<string>()
  return (
    <div className="fill">
      <Tabs value={tab} onValue={setTab} tabs={[{ id: 'findings', label: 'Findings' }, { id: 'demos', label: 'Exploit demonstrations' }]} />
      {/* Both stay mounted so a scan and the results of a run survive switching. */}
      <div className="grow" hidden={tab !== 'findings'}>
        {project ? <Findings key={project.root} onDemo={(id) => { setDemo(id); setTab('demos') }} /> : (
          <Empty icon="shield" title="No project open">
            <p>Open a project to scan it. The exploit demonstrations work without one.</p>
            <div className="row"><Button kind="primary" icon="folderOpen" onClick={() => openPanel('home', 'develop')}>Open a project</Button><Button icon="play" onClick={() => setTab('demos')}>Exploit demonstrations</Button></div>
          </Empty>
        )}
      </div>
      <div className="grow" hidden={tab !== 'demos'}><Demonstrations focus={demo} /></div>
    </div>
  )
}

// ---- findings ----

const sourcesOf = (f: Finding) => f.sources.map((s) => TOOL_NAMES[s.tool]).join(', ')
const ORDER = Object.keys(SEVERITY) as Severity[]

function Findings({ onDemo }: { onDemo: (id: string) => void }) {
  const fsVersion = useStore((s) => s.fsVersion)
  const { lint, external, findings, busy, error } = useScan()
  const issues = useAudit((s) => s.audit?.issues)
  const [view, setView] = useState<'risks' | 'other' | 'silenced' | 'aside'>('risks')
  const [picked, setPicked] = useState<string>()
  const [ref, width] = useWidth()
  const short = useShort()
  useEffect(() => setPicked(undefined), [lint?.found])

  const found = findings ?? []
  const inAudit = useMemo(() => decisions(issues ?? [], found), [findings, issues])
  const aside = found.filter((f) => inAudit.get(f)?.issue.status === 'rejected' && !asksAgain(inAudit.get(f)))
  // Once it is in the audit, it is like any other.
  const silenced = found.filter((f) => f.silenced && !inAudit.get(f))
  const rest = found.filter((f) => !aside.includes(f) && !silenced.includes(f))
  const count = (s: Severity) => rest.filter((f) => f.severity === s).length
  const risks = rest.filter((f) => RISKS.includes(f.severity))
  const other = rest.filter((f) => !RISKS.includes(f.severity))
  const at = (view === 'aside' && !aside.length) || (view === 'silenced' && !silenced.length) ? 'risks' : view
  const shown = { risks, other, silenced, aside }[at]
  const quiet = silenced.filter((f) => RISKS.includes(f.severity)).length, unread = lint?.unread ?? 0
  const groups = ORDER.map((s) => ({ s, group: shown.filter((f) => f.severity === s) })).filter((g) => g.group.length)
  const current = shown.find((f) => keyOf(f) === picked) ?? groups[0]?.group[0]
  const narrow = width < 760

  const list = (
    <div>
      {groups.map(({ s, group }) => (
        <section key={s} aria-label={`${SEVERITY[s].word}, ${group.length}`}>
          <div className="sec-group"><Badge tone={SEVERITY[s].tone}>{SEVERITY[s].word}</Badge><span className="count">{group.length}</span></div>
          {group.map((f, i) => (
            <button key={i} type="button" className={cx('sec-find', f === current && 'on')} aria-pressed={f === current} onClick={() => setPicked(keyOf(f))}>
              <span>{inline(f.message)}</span><span className="mono nowrap">{f.file && `${short(f.file)}:${f.line}`}</span><span className="mono">{f.id}</span>
              {inAudit.get(f) && <Decided of={inAudit.get(f)!} />}
              {Object.keys(external).length > 0 && <span className="muted nowrap">{sourcesOf(f)}</span>}
            </button>
          ))}
        </section>
      ))}
    </div>
  )

  return (
    <div className="fill" ref={ref}>
      <Toolbar>
        <Button kind="primary" icon="shield" disabled={busy} onClick={() => void scan().catch(() => {})}>{lint ? 'Scan again' : 'Scan'}</Button>
        {busy && <span className="row muted" role="status"><span className="spinner" />Running forge lint…</span>}
        {[...(lint ? [lint] : []), ...Object.values(external)].some((r) => r.version !== fsVersion) && !busy && <span className="muted">Files have changed since this scan, so lines may be off.</span>}
        <span className="spacer" />
        <span className="muted">A linter finds known patterns. It is not an audit.</span>
      </Toolbar>
      <Analysers />
      {error && <div className="pad"><ErrorBox error={error.message} detail={error.detail} /><div className="row"><Button icon="bug" onClick={() => openProblems()}>Open Problems</Button></div></div>}
      {!findings && !error && (
        <div className="grow"><Empty icon="shield" title="Not scanned yet"><p>Runs <code>forge lint</code> on the project’s contracts and explains what it finds. Slither, if you have it, adds its findings to the same list, and <b>Audit</b> shows them, too.</p></Empty></div>
      )}
      {findings && (
        <>
          <div className="pad">
            <Stats>
              <Stat label="High" value={int(count('high'))} /><Stat label="Medium" value={int(count('medium'))} /><Stat label="Low" value={int(count('low'))} />
              <Stat label="Style, gas and size" value={int(other.length)} />
            </Stats>
            {silenced.length > 0 && <Note tone="warning"><div className="row"><span>The project keeps scanners from reporting {[quiet > 0 && `${int(quiet)} ${quiet === 1 ? 'risk' : 'risks'}`, silenced.length > quiet && `${int(silenced.length - quiet)} about style, gas and size`].filter(Boolean).join(' and ')}, by its settings or by comments in the code. That is not counted above.</span><Button small onClick={() => setView('silenced')}>Show</Button></div></Note>}
            {unread > 0 && <Note tone="warning">{unread === 1 ? 'A comment in the code keeps' : `${int(unread)} comments in the code keep`} <code>forge lint</code> from reporting something. What that is could not be found out, as the project uses files outside of its folder. Search for <code>forge-lint:</code> in the explorer.</Note>}
          </div>
          <Tabs value={at} onValue={setView} tabs={[{ id: 'risks', label: 'Risks', count: risks.length }, { id: 'other', label: 'Style, gas and size', count: other.length }, ...(silenced.length ? [{ id: 'silenced' as const, label: 'Silenced by the project', count: silenced.length }] : []), ...(aside.length ? [{ id: 'aside' as const, label: 'Not a flaw', count: aside.length }] : [])]} />
          <div className="grow">
            {!current
              ? <Empty icon="check" title={at === 'risks' ? aside.length ? 'Everything else is set aside' : quiet || unread ? 'Nothing else' : 'No known risk patterns found' : 'Nothing to report'}>{at === 'risks' && <p>That is a good start, not proof of safety: logic errors, economic attacks and missing access rules look like ordinary code to a linter.</p>}</Empty>
              : <Split key={String(narrow)} vertical={narrow} size={narrow ? 34 : 40}>{[list, <ScanDetail key={keyOf(current)} finding={current} decision={inAudit.get(current)} onDemo={onDemo} />]}</Split>}
          </div>
        </>
      )}
    </div>
  )
}

// ---- demonstrations ----

function Demonstrations({ focus }: { focus?: string }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = focus && box.current?.querySelector<HTMLElement>(`[data-demo="${focus}"]`)
    const scroller = box.current?.parentElement
    if (el && scroller) scroller.scrollTop = el.offsetTop - 10
  }, [focus])
  return (
    <div className="pad" ref={box}>
      <Note>Each attack runs for real against a flawed contract and its fix, both deployed fresh on your local node. The transactions stay on this machine.</Note>
      {DEMOS.map((d) => <Demonstration key={d.id} demo={d} />)}
    </div>
  )
}

function Demonstration({ demo: d }: { demo: Demo }) {
  const [values, setValues] = useState(d.inputs.map((i) => i.value))
  const [sides, setSides] = useState<[Side, Side]>()
  const [error, setError] = useState<string>()
  const managed = useStore((s) => !s.node.running || s.node.managed)
  const url = useStore((s) => s.node.url)
  // The transactions are gone when the node stops, even if the next one has the same address.
  useEffect(() => setSides(undefined), [url])
  const run = async () => {
    setError(undefined)
    setSides(undefined)
    try {
      setSides(await d.run(values))
    } catch (e) {
      setError(errText(e))
    }
  }
  return (
    <div data-demo={d.id} className="section">
      <Section title={d.title}>
        <p className="sec-summary">{inline(d.idea)}</p>
        <div className="sec-inputs">
          {d.inputs.map((input, i) => (
            <Field key={input.label} label={`${input.label}: ${int(values[i])} ${input.unit}`}>
              <Slider aria-label={input.label} min={input.min} max={input.max} value={values[i]} onValue={(v) => setValues(values.map((x, n) => (n === i ? v : x)))} />
            </Field>
          ))}
        </div>
        <div className="row">
          <Button icon="play" disabled={!managed} onClick={run}>Run the attack</Button>
          {!managed && <span className="muted">Only on a node started by this app. Detach, then start Anvil.</span>}
        </div>
        {error && <ErrorBox error={error} />}
        <div className="sec-sides">
          <Outcome title="Flawed" contract={d.flawed} side={sides?.[0]} />
          <Outcome title="Fixed" contract={d.fixed} side={sides?.[1]} />
        </div>
      </Section>
    </div>
  )
}

function Outcome({ title, contract, side }: { title: string; contract: Demo['flawed']; side?: Side }) {
  const { source, line } = useMemo(() => {
    const source = labDeclaration(labContract(contract.contract))
    return { source, line: source.split('\n').findIndex((l) => l.includes(contract.line)) + 1 }
  }, [contract])
  return (
    <div className="sec-side">
      <div className="row">
        <h3>{title}: <span className="mono">{contract.contract}</span></h3>
        {side && <Badge tone={side.exploited ? 'critical' : 'good'}>{side.exploited ? 'Exploited' : 'Held'}</Badge>}
        <span className="spacer" />
        {side && <Button small icon="eye" onClick={() => openTx(side.tx)}>Open transaction</Button>}
      </div>
      {side && (
        <div className="stack" aria-live="polite">
          <p className="sec-summary">{side.summary}</p>
          <table className="table">
            <thead><tr><th /><th className="num">Before</th><th className="num">After</th></tr></thead>
            <tbody>{side.rows.map((r) => <tr key={r.label}><td>{r.label}</td><td className="num">{r.before}</td><td className="num">{r.after}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      <div className="sec-snippet"><Code source={source} active={{ start: line, end: line }} /></div>
    </div>
  )
}
