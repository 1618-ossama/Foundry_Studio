import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { call } from '../backend'
import { Badge, Button, cx, Empty, ErrorBox, Input, Tabs, Toolbar } from '../components/ui'
import { clock, duration } from '../lib/format'
import type { MessageKind } from '../lib/messages'
import { drawn } from '../lib/tail'
import { build, isEarly, isHelper, openFile, openPanel, set, useBuild, useStore, type Diagnostic, type Job, type ProblemsTab } from '../store'
import './Problems.css'

export default function ProblemsPanel() {
  const tab = useStore((s) => s.problemsTab)
  const problems = useStore((s) => s.diagnostics.length)
  const running = useStore((s) => s.jobs.filter((j) => j.code === undefined && !isHelper(j)).length)
  return (
    <div className="fill prb">
      <Tabs
        value={tab}
        onValue={(problemsTab: ProblemsTab) => set({ problemsTab })}
        tabs={[
          { id: 'problems', label: 'Problems', count: problems || undefined },
          { id: 'messages', label: 'Messages' },
          { id: 'output', label: 'Output', count: running || undefined },
          { id: 'log', label: 'Node log' },
        ]}
      />
      {tab === 'problems' ? <Diagnostics /> : tab === 'messages' ? <Messages /> : tab === 'output' ? <Output /> : <NodeLog />}
    </div>
  )
}

// ---- problems ----

const tone = (severity: string) => (severity === 'error' ? 'critical' : severity === 'warning' ? 'warning' : 'info')
const RANK: Record<string, number> = { error: 0, warning: 1 }
const rank = (d: Diagnostic) => RANK[d.severity] ?? 2

function Diagnostics() {
  const project = useStore((s) => s.project)
  const diagnostics = useStore((s) => s.diagnostics)
  const built = useBuild()
  const last = useStore((s) => s.lastBuild)
  if (!project) return <Empty icon="folder" title="No project open"><p>Compiler errors and warnings appear here.</p><Button icon="folder" onClick={() => openPanel('explorer', 'develop')}>Open a project</Button></Empty>
  const failure = built.state === 'failed' && last.state === 'failed' && (
    <div className="pad">
      <ErrorBox error={`${built.title} at ${clock(last.at)}: ${last.message}`} detail={last.detail} />
      <div className="row">
        <Button icon="layers" onClick={() => build()}>Build again</Button>
        {last.kind === 'tool_missing' && <Button icon="gear" onClick={() => openPanel('settings')}>Open Settings</Button>}
      </div>
    </div>
  )
  if (!diagnostics.length) {
    if (failure) return <div className="grow">{failure}</div>
    if (built.state === 'building') return <Empty title={built.title} />
    return <Empty icon={built.state === 'ok' ? 'check' : 'layers'} title={built.state === 'ok' ? 'No problems' : built.title}><p>{built.text}</p><Button icon="layers" onClick={() => build()}>{built.state === 'ok' ? 'Build again' : 'Build'}</Button></Empty>
  }
  const files = [...new Set(diagnostics.map((d) => d.file ?? ''))]
  return (
    <div className="grow">
      {failure}
      {files.map((file) => {
        const list = diagnostics.filter((d) => (d.file ?? '') === file).sort((a, b) => rank(a) - rank(b) || (a.line ?? 0) - (b.line ?? 0))
        return (
          <section key={file} aria-label={file || 'Project'}>
            <h3 className="prb-file"><span className={cx('ellipsis', file && 'mono')} title={file}>{file || 'Project'}</span><span className="count">{list.length}</span></h3>
            <ul className="prb-list">
              {list.map((d, i) => {
                const body = (
                  <>
                    <Badge tone={tone(d.severity)}>{d.severity[0].toUpperCase() + d.severity.slice(1)}</Badge>
                    <span className="prb-message">{d.message}{d.code && <span className="muted"> ({d.code})</span>}</span>
                    {d.line && <span className="prb-at mono muted">{d.line}:{d.column}</span>}
                  </>
                )
                return (
                  <li key={`${d.line}-${d.code}-${i}`}>
                    {file ? <button type="button" title={d.formatted ?? d.message} onClick={() => openFile(file, d.line ?? 1)}>{body}</button> : <div title={d.formatted}>{body}</div>}
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

// ---- messages ----

const KIND: Record<MessageKind, ReactNode> = { error: <Badge tone="critical">Error</Badge>, info: <Badge tone="good">Done</Badge>, note: <Badge tone="warning">Note</Badge> }

function Messages() {
  const messages = useStore((s) => s.messages)
  if (!messages.length) return <Empty title="No messages yet"><p>What the app reports in the corner of the window can be read again here.</p></Empty>
  return (
    <ul className="grow prb-messages" aria-label="Messages">
      {[...messages].reverse().map((m) => (
        <li key={m.id}>
          <span className="mono muted">{clock(m.at, true)}</span>
          {KIND[m.kind]}
          <div>
            {m.text}{m.times > 1 && <span className="muted"> ({m.times} times)</span>}
            {m.detail && <details><summary>Details</summary><pre>{m.detail}</pre></details>}
          </div>
        </li>
      ))}
    </ul>
  )
}

// ---- streamed text ----

/** Follows new output unless the reader has scrolled up. */
function Follow({ version, className, children }: { version: unknown; className?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  useLayoutEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [version])
  return (
    <div ref={box} className={cx('prb-stream', className)} tabIndex={0} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }}>
      {children}
    </div>
  )
}

// ---- output ----

const command = (j: Job) => `${j.tool} ${j.args.join(' ')}`
const Status = ({ job }: { job: Job }) =>
  job.code === undefined ? <Badge tone="info"><span className="spinner" />Running</Badge>
    : job.cancelled ? <Badge tone="warning">Cancelled</Badge>
      : job.code === 0 ? <Badge tone="good">Done</Badge>
        : <Badge tone="critical">Exit {job.code}</Badge>

function Output() {
  const all = useStore((s) => s.jobs)
  const jobs = all.filter((j) => !isHelper(j) || (!!j.code && !isEarly(j)))
  const [picked, setPicked] = useState<number | null>(null)
  if (!jobs.length) return <Empty icon="terminal" title="No output yet"><p>Builds, tests and other Foundry runs are listed here as they happen.</p></Empty>
  // Without a choice, follow the newest run.
  const job = jobs.find((j) => j.id === picked) ?? jobs[jobs.length - 1]
  return (
    <div className="grow prb-output">
      <div className="prb-split">
        <ul className="prb-jobs" aria-label="Runs">
          {[...jobs].reverse().map((j) => (
            <li key={j.id}>
              <button type="button" className={cx(j.id === job.id && 'on')} aria-current={j.id === job.id} title={command(j)} onClick={() => setPicked(j.id === jobs[jobs.length - 1].id ? null : j.id)}>
                <span className="mono ellipsis">{command(j)}</span>
                <Status job={j} />
                <span className="muted prb-ms">{j.ms !== undefined && duration(j.ms)}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="prb-detail">
          <div className="prb-head">
            <span className="mono">{command(job)}</span>
            {job.code === undefined && <Button small icon="stop" onClick={() => call('job.cancel', { id: job.id })}>Cancel</Button>}
          </div>
          <Follow key={job.id} version={job.lines}>
            {job.lines.length ? drawn(job.lines.map((l) => l.line), job.skipped) : <span className="muted">{job.code === undefined ? 'Waiting for output…' : 'This run printed nothing here.'}</span>}
          </Follow>
        </div>
      </div>
    </div>
  )
}

// ---- node log ----

function NodeLog() {
  const log = useStore((s) => s.nodeLog)
  const node = useStore((s) => s.node)
  const [filter, setFilter] = useState('')
  const needle = filter.toLowerCase()
  const lines = needle ? log.filter((l) => l.toLowerCase().includes(needle)) : log
  if (!log.length)
    return (
      <Empty icon="node" title="No node output">
        <p>{!node.running ? 'Start Anvil to see its log.' : node.managed ? 'Waiting for the node to print something.' : 'An attached endpoint does not share its log.'}</p>
        {!node.running && <Button icon="play" onClick={() => call('anvil.start', {})}>Start Anvil</Button>}
      </Empty>
    )
  return (
    <>
      <Toolbar>
        <Input aria-label="Filter node log" placeholder="Filter log lines" value={filter} onValue={setFilter} />
      </Toolbar>
      <Follow version={lines} className="grow">
        {lines.length ? drawn(lines) : <span className="muted">No lines match “{filter}”.</span>}
      </Follow>
    </>
  )
}
