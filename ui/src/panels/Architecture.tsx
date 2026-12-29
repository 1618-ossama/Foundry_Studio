import { useEffect, useMemo, useState } from 'react'
import { call } from '../backend'
import { Graph, type GEdge, type GNode } from '../components/Graph'
import { Button, Check, Empty, ErrorBox, Input, Toolbar } from '../components/ui'
import { errText } from '../lib/format'
import { byteRangeToLines, originalOffset } from '../lib/evm'
import { build, get, openFile, openPanel, set, useStore } from '../store'
import './Architecture.css'

interface Member { name: string; visibility: string | null; mutability: string | null; type: string | null; src: string }
type Kind = 'contract' | 'abstract' | 'interface' | 'library'
type Relation = 'inherits' | 'creates' | 'uses' | 'references'
interface ANode { id: string; name: string; source: string; build: string; src: string; kind: Kind; dependency: boolean; functions: Member[]; variables: Member[]; events: Member[]; errors: Member[]; modifiers: Member[] }
interface AEdge { from: string; to: string; kind: Relation }
interface Data { nodes: ANode[]; edges: AEdge[] }

const TONE: Record<Kind, NonNullable<GNode['tone']>> = { contract: 'blue', abstract: 'yellow', interface: 'aqua', library: 'magenta' }
const EDGE: Record<Relation, Pick<GEdge, 'tone' | 'dashed'>> = { inherits: { tone: 'blue' }, creates: { tone: 'aqua' }, uses: { tone: 'aqua', dashed: true }, references: { tone: 'muted', dashed: true } }
const INCOMING: Record<Relation, string> = { inherits: 'Inherited by', creates: 'Created by', uses: 'Used by', references: 'Referenced by' }
const OUTGOING: Record<Relation, string> = { inherits: 'Inherits', creates: 'Creates', uses: 'Uses', references: 'References' }
const isTest = (n: ANode) => /\.[ts]\.sol$/.test(n.source) || /^(test|script)\//.test(n.source)

export default function Architecture() {
  const project = useStore((s) => s.project)
  const contracts = useStore((s) => s.contracts)
  const building = useStore((s) => s.building)
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [tests, setTests] = useState(false)
  const [deps, setDeps] = useState(false)
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<string | null>(null)

  useEffect(() => {
    setData(null)
    setSelected(null)
  }, [project?.root])
  useEffect(() => {
    if (!project) return
    let live = true
    setError('')
    call<Data>('contracts.graph').then((d) => live && setData(d), (e) => live && setError(errText(e)))
    return () => void (live = false)
  }, [project?.root, contracts, attempt])

  const view = useMemo(() => {
    const scope = data?.nodes.filter((n) => (tests || !isTest(n)) && (deps || !n.dependency)) ?? []
    const q = filter.trim().toLowerCase()
    let nodes = scope
    let edges = (data?.edges ?? []).filter((e) => scope.some((n) => n.id === e.from) && scope.some((n) => n.id === e.to))
    const matches = new Set(scope.filter((n) => `${n.name} ${n.source}`.toLowerCase().includes(q)).map((n) => n.id))
    if (q) {
      // Matches keep their direct neighbours, so a result is never shown without its context.
      const near = new Set(matches)
      for (const e of edges) {
        if (matches.has(e.from)) near.add(e.to)
        if (matches.has(e.to)) near.add(e.from)
      }
      nodes = scope.filter((n) => near.has(n.id))
      edges = edges.filter((e) => near.has(e.from) && near.has(e.to))
    }
    return { nodes, edges, first: q ? nodes.find((n) => matches.has(n.id))?.id : undefined }
  }, [data, tests, deps, filter])

  if (!project) return <Empty icon="graph" title="No project open"><p>Open a project to see how its contracts relate.</p><Button kind="primary" icon="folder" onClick={() => openPanel('home', 'develop')}>Open a project</Button></Empty>
  if (error) return <div className="pad"><ErrorBox error={error} /><div className="row"><Button icon="refresh" onClick={() => setAttempt((n) => n + 1)}>Try again</Button></div></div>
  if (!data) return <Empty title="Reading compiler output…" />
  if (!data.nodes.length) return <Empty icon="graph" title="Not built yet"><p>The diagram is drawn from the compiler output.</p><Button kind="primary" icon="layers" disabled={building} onClick={() => build()}>{building ? 'Building…' : 'Build'}</Button></Empty>

  const current = view.nodes.find((n) => n.id === selected)
  const near = new Set(current ? [current.id, ...view.edges.flatMap((e) => (e.from === current.id ? [e.to] : e.to === current.id ? [e.from] : []))] : [])
  const nodes: GNode[] = view.nodes.map((n) => ({
    id: n.id, title: n.name, kind: `${n.kind}${n.dependency ? ' · dependency' : ''}`,
    tone: current && !near.has(n.id) ? 'muted' : TONE[n.kind], lines: [`${n.functions.length} functions · ${n.variables.length} variables`],
  }))
  const edges: GEdge[] = view.edges.map((e) => {
    const active = !!current && (e.from === current.id || e.to === current.id)
    return { from: e.from, to: e.to, ...EDGE[e.kind], active, label: active ? e.kind : undefined }
  })

  return (
    <div className="fill arch">
      <Toolbar>
        <Input aria-label="Filter contracts" placeholder="Filter contracts" value={filter} onValue={setFilter} style={{ flex: '1 1 140px', width: 'auto', maxWidth: 260 }} onKeyDown={(e) => e.key === 'Enter' && view.first && setSelected(view.first)} />
        <Check checked={tests} onValue={setTests}>Tests and scripts</Check>
        <Check checked={deps} onValue={setDeps}>Dependencies</Check>
      </Toolbar>
      <div className="arch-legend" aria-label="Legend">
        {(Object.keys(EDGE) as Relation[]).map((k) => <span key={k}><i className={`arch-line arch-${k}`} />{k}</span>)}
        {(Object.keys(TONE) as Kind[]).map((k) => <span key={k}><i className={`arch-box arch-${k}`} />{k}</span>)}
      </div>
      <div className="arch-body">
        <div className="arch-graph">
          {view.nodes.length
            ? <Graph nodes={nodes} edges={edges} selected={current?.id} onSelect={setSelected} direction="TB" />
            : <Empty title="Nothing to show"><p>{filter ? 'No contract matches the filter.' : 'Only tests, scripts or dependencies were found. Turn them on above.'}</p></Empty>}
        </div>
        {current && <Details key={current.id} node={current} data={data} onSelect={(n) => { if (isTest(n)) setTests(true); if (n.dependency) setDeps(true); setFilter(''); setSelected(n.id) }} onClose={() => setSelected(null)} />}
      </div>
    </div>
  )
}

function Details({ node, data, onSelect, onClose }: { node: ANode; data: Data; onSelect: (n: ANode) => void; onClose: () => void }) {
  const open = async (src: string) => {
    const [start, , file] = src.split(':').map(Number)
    const text = await call<string>('project.read', { path: node.source })
    openFile(node.source, byteRangeToLines(text, originalOffset(start, get().builds[node.build]?.edits[file]), 0).start.line)
  }
  const relations = (dir: 'from' | 'to') => {
    const other = dir === 'from' ? 'to' : 'from'
    return (Object.keys(EDGE) as Relation[]).flatMap((k) => {
      const list = data.edges.filter((e) => e[dir] === node.id && e.kind === k).flatMap((e) => data.nodes.filter((n) => n.id === e[other]))
      return list.length ? [
        <div key={dir + k} className="arch-relation">
          <span className="muted">{(dir === 'from' ? OUTGOING : INCOMING)[k]}</span>
          <span>{list.map((n) => <button key={n.id} type="button" className="arch-link" title={n.source} onClick={() => onSelect(n)}>{n.name}</button>)}</span>
        </div>,
      ] : []
    })
  }
  const group = (title: string, members: Member[], text: (m: Member) => string) =>
    members.length > 0 && (
      <section key={title}>
        <h4>{title} <span className="count">{members.length}</span></h4>
        {members.map((m) => <button key={m.src} type="button" className="arch-member" title="Open in the editor" onClick={() => open(m.src)}>{text(m)}</button>)}
      </section>
    )
  const functions = (v: string) =>
    group(`${v[0].toUpperCase()}${v.slice(1)} functions`, node.functions.filter((f) => f.visibility === v), (f) => `${f.name}${f.mutability && f.mutability !== 'nonpayable' ? ` · ${f.mutability}` : ''}`)
  const rows = [...relations('from'), ...relations('to')]
  return (
    <aside className="arch-details" aria-label={`${node.name} details`}>
      <header>
        <div><h3>{node.name}</h3><span className="muted">{node.kind} · <span className="mono">{node.source}</span></span></div>
        <Button small kind="ghost" icon="cross" aria-label="Close details" onClick={onClose} />
      </header>
      <div className="row">
        <Button small icon="file" onClick={() => open(node.src)}>Open source</Button>
        {!node.dependency && <Button small icon="play" onClick={() => { set({ selectedContract: node.name }); openPanel('interact') }}>Interact</Button>}
      </div>
      {rows.length > 0 && <section>{rows}</section>}
      {['external', 'public', 'internal', 'private'].map(functions)}
      {group('State variables', node.variables, (v) => `${v.name} : ${v.type}${v.visibility === 'public' ? ' · public' : ''}`)}
      {group('Modifiers', node.modifiers, (m) => m.name)}
      {group('Events', node.events, (m) => m.name)}
      {group('Errors', node.errors, (m) => m.name)}
    </aside>
  )
}
