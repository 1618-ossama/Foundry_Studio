import dagre from '@dagrejs/dagre'
import { Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { cx } from './ui'

export interface GNode { id: string; title: string; kind?: string; lines?: ReactNode[]; tone?: 'accent' | 'blue' | 'aqua' | 'yellow' | 'magenta' | 'good' | 'critical' | 'muted'; width?: number; height?: number }
export interface GEdge { from: string; to: string; label?: string; dashed?: boolean; active?: boolean; tone?: 'blue' | 'accent' | 'aqua' | 'muted' }

const Box = ({ data, selected }: NodeProps<Node<{ n: GNode; h: boolean }>>) => (
  <div className={cx('gnode', data.n.tone, selected && 'selected')} style={{ width: data.n.width ?? 190 }}>
    <Handle type="target" position={data.h ? Position.Left : Position.Top} />
    {data.n.kind && <small>{data.n.kind}</small>}
    <strong title={data.n.title}>{data.n.title}</strong>
    {data.n.lines?.map((l, i) => <div key={i}>{l}</div>)}
    <Handle type="source" position={data.h ? Position.Right : Position.Bottom} />
  </div>
)
const nodeTypes = { box: Box }
const TONE = { blue: 'var(--s1)', accent: 'var(--s2)', aqua: 'var(--s3)', muted: 'var(--line-strong)' }

/** Auto-laid-out interactive diagram. Clicking a node reports its id; clicking empty canvas reports null. */
export function Graph(props: { nodes: GNode[]; edges: GEdge[]; selected?: string | null; onSelect?: (id: string | null) => void; direction?: 'LR' | 'TB' }) {
  return <ReactFlowProvider><Inner {...props} /></ReactFlowProvider>
}
function Inner({ nodes, edges, selected, onSelect, direction = 'LR' }: Parameters<typeof Graph>[0]) {
  const flow = useReactFlow()
  const shape = JSON.stringify([nodes.map((n) => [n.id, n.width, n.height, n.lines?.length]), edges.map((e) => [e.from, e.to]), direction])
  const positions = useMemo(() => {
    const g = new dagre.graphlib.Graph({ multigraph: true })
    g.setGraph({ rankdir: direction, nodesep: 26, ranksep: 72 })
    g.setDefaultEdgeLabel(() => ({}))
    const size = (n: GNode) => ({ width: n.width ?? 190, height: n.height ?? 46 + (n.lines?.length ?? 0) * 18 })
    nodes.forEach((n) => g.setNode(n.id, size(n)))
    edges.forEach((e, i) => g.hasNode(e.from) && g.hasNode(e.to) && g.setEdge(e.from, e.to, {}, String(i)))
    dagre.layout(g)
    return new Map(nodes.map((n) => { const p = g.node(n.id); const s = size(n); return [n.id, { x: p.x - s.width / 2, y: p.y - s.height / 2 }] }))
    // Layout depends only on shape, so live data updates do not move nodes around.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape])
  const rn: Node[] = nodes.map((n) => ({ id: n.id, type: 'box', position: positions.get(n.id) ?? { x: 0, y: 0 }, data: { n, h: direction === 'LR' }, selected: n.id === selected }))
  const re: Edge[] = edges.map((e, i) => {
    const color = TONE[e.active ? 'accent' : e.tone ?? 'muted']
    return { id: `${i}:${e.from}>${e.to}`, source: e.from, target: e.to, label: e.label, animated: e.active, markerEnd: { type: MarkerType.ArrowClosed, color }, style: { stroke: color, strokeWidth: e.active ? 2 : 1.4, strokeDasharray: e.dashed ? '5 4' : undefined } }
  })
  useEffect(() => {
    const t = setTimeout(() => void flow.fitView({ padding: '8%', maxZoom: 1.1 }), 30)
    return () => clearTimeout(t)
  }, [positions, flow])
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>
    const ro = new ResizeObserver(() => {
      clearTimeout(t)
      t = setTimeout(() => void flow.fitView({ padding: '8%', maxZoom: 1.1 }), 80)
    })
    ro.observe(box.current!)
    return () => { clearTimeout(t); ro.disconnect() }
  }, [flow])
  return (
    <ReactFlow ref={box} nodes={rn} edges={re} nodeTypes={nodeTypes} fitView minZoom={0.1} nodesConnectable={false} panActivationKeyCode={null} selectionKeyCode={null} deleteKeyCode={null} proOptions={{ hideAttribution: false }}
      onNodeClick={(_, n) => onSelect?.(n.id)} onPaneClick={() => onSelect?.(null)}>
      <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="var(--line)" />
      <Controls showInteractive={false} />
    </ReactFlow>
  )
}
