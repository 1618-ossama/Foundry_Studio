import { useLayoutEffect, useRef } from 'react'
import { cx } from '../components/ui'
import { EPOCH, headOf, type State, type Status } from './consensus-model'

export const STATUS: Record<Status, { label: string; mark: string }> = {
  finalized: { label: 'Finalised', mark: 'F' },
  justified: { label: 'Justified', mark: 'J' },
  'head-chain': { label: 'On the head chain', mark: '' },
  orphaned: { label: 'Orphaned (off the head chain)', mark: '×' },
}
const X = 46, Y = 36, W = 36, H = 24

/** Lane 0 is the head chain; every side branch takes the first lane that is free where it starts. */
function lanes(state: State, status: Status[]) {
  const lane: number[] = []
  const end: number[] = []
  for (const b of state.blocks) {
    if (status[b.id] !== 'orphaned') lane[b.id] = 0
    else {
      const parent = state.blocks[b.parent]
      let l = lane[b.parent] > 0 && end[lane[b.parent]] === parent.slot ? lane[b.parent] : 1
      if (l !== lane[b.parent]) while (end[l] !== undefined && end[l] >= parent.slot) l++
      lane[b.id] = l
      end[l] = b.slot
    }
  }
  return lane
}

export function BlockTree({ state, status, selected, onSelect }: { state: State; status: Status[]; selected: number | null; onSelect: (id: number) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    // A reset run starts following the newest block again.
    if (state.slot === 0) follow.current = true
    if (follow.current && box.current) box.current.scrollLeft = box.current.scrollWidth
  }, [state.slot, state.blocks.length])

  const lane = lanes(state, status)
  const head = headOf(state)
  const width = (state.slot + 1) * X + 20
  const height = (Math.max(0, ...lane) + 1) * Y + 26
  const x = (slot: number) => 10 + slot * X
  const y = (id: number) => 22 + lane[id] * Y
  return (
    <div className="consensus-tree" ref={box} onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollLeft + el.clientWidth >= el.scrollWidth - 40 }}>
      <svg width={width} height={height} role="group" aria-label="Block tree">
        {Array.from({ length: Math.floor(state.slot / EPOCH) + 1 }, (_, e) => (
          <g key={e}>
            <line className="consensus-epoch" x1={x(e * EPOCH) - 5} x2={x(e * EPOCH) - 5} y1={0} y2={height} />
            <text x={x(e * EPOCH)} y={12}>epoch {e}</text>
          </g>
        ))}
        {state.blocks.slice(1).map((b) => {
          const from = [x(state.blocks[b.parent].slot) + W, y(b.parent) + H / 2]
          const to = [x(b.slot), y(b.id) + H / 2]
          return <path key={b.id} className={cx('consensus-link', status[b.id])} d={lane[b.id] === lane[b.parent] ? `M${from}L${to}` : `M${from[0] - W / 2},${from[1]}V${to[1]}H${to[0]}`} />
        })}
        {state.blocks.map((b) => (
          <g key={b.id} className={cx('consensus-block', status[b.id], selected === b.id && 'selected')} role="button" tabIndex={0}
            aria-label={`Block at slot ${b.slot}, ${STATUS[status[b.id]].label}${b.id === head ? ', head' : ''}`} aria-pressed={selected === b.id}
            onClick={() => onSelect(b.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(b.id) } }}>
            <rect x={x(b.slot)} y={y(b.id)} width={W} height={H} rx={4} />
            <text x={x(b.slot) + W / 2} y={y(b.id) + 16} textAnchor="middle">{b.slot}{STATUS[status[b.id]].mark && ` ${STATUS[status[b.id]].mark}`}</text>
            {b.id === head && <path className="consensus-head" d={`M${x(b.slot)},${y(b.id) + H + 4}h${W}`} />}
          </g>
        ))}
      </svg>
    </div>
  )
}
