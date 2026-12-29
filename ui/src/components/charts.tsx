import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { compact } from '../lib/format'
import { cx } from './ui'

/** Categorical slots, fixed order. Colour follows the entity: give each series a stable slot. */
export const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)']

export function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current!
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    // Before anything is painted: what depends on the width would otherwise be built twice.
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  return [ref, width] as const
}

export function niceTicks(min: number, max: number, n = 4): number[] {
  if (!(max > min)) return [min]
  const raw = (max - min) / n
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!
  const out = []
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)))
  return out
}

export const Legend = ({ items }: { items: { name: string; color: string }[] }) => (
  <div className="legend">{items.map((i) => <span key={i.name}><i style={{ background: i.color }} />{i.name}</span>)}</div>
)

export interface Series { name: string; slot: number; points: [number, number][]; area?: boolean; step?: boolean }
export interface Marker { x: number; y: number; label: string; slot: number }

/** Line chart with crosshair tooltip. `cursor` draws a persistent position; `onPick` makes it seekable. */
export function LineChart({ series, height = 180, x = compact, y = compact, xLabel, yLabel, refLine, markers = [], cursor, onPick, yMin, yMax }: {
  series: Series[]; height?: number; x?: (v: number) => string; y?: (v: number) => string; xLabel?: string; yLabel?: string
  refLine?: { y: number; label: string }; markers?: Marker[]; cursor?: number; onPick?: (x: number) => void; yMin?: number; yMax?: number
}) {
  const [ref, width] = useWidth()
  const [hover, setHover] = useState<number | null>(null)
  const pts = series.flatMap((s) => s.points)
  const m = { t: 10, r: 14, b: xLabel ? 34 : 22, l: 54 }
  const w = Math.max(10, width - m.l - m.r), h = height - m.t - m.b
  if (!pts.length) return <div ref={ref} className="chart muted" style={{ height }}>No data yet</div>
  const xs = pts.map((p) => p[0]), ys = [...pts.map((p) => p[1]), ...(refLine ? [refLine.y] : []), ...markers.map((k) => k.y)]
  const min = (a: number[]) => a.reduce((p, c) => (c < p ? c : p)), max = (a: number[]) => a.reduce((p, c) => (c > p ? c : p))
  const [x0, x1] = [min(xs), max(xs)]
  let [y0, y1] = [yMin ?? min(ys), yMax ?? max(ys)]
  if (y0 === y1) [y0, y1] = [y0 - (Math.abs(y0) * 0.05 || 1), y1 + (Math.abs(y1) * 0.05 || 1)]
  const sx = (v: number) => m.l + (x1 === x0 ? w / 2 : ((v - x0) / (x1 - x0)) * w)
  const sy = (v: number) => m.t + h - ((Math.min(y1, Math.max(y0, v)) - y0) / (y1 - y0)) * h
  const nearest = (s: Series, v: number) => s.points.reduce((a, b) => (Math.abs(b[0] - v) < Math.abs(a[0] - v) ? b : a), s.points[0])
  const path = (s: Series) => s.points.map(([px, py], i) => (i === 0 ? `M${sx(px)},${sy(py)}` : s.step ? `H${sx(px)}V${sy(py)}` : `L${sx(px)},${sy(py)}`)).join('')
  const at = (e: React.PointerEvent) => {
    const px = e.clientX - ref.current!.getBoundingClientRect().left
    const v = x0 + ((px - m.l) / w) * (x1 - x0)
    return nearest(series.find((s) => s.points.length)!, v)[0]
  }
  return (
    <div className="chart" ref={ref}>
      {series.length > 1 && <Legend items={series.map((s) => ({ name: s.name, color: SERIES[s.slot] }))} />}
      <svg width={width} height={height} role="img" aria-label={`${yLabel ?? series.map((s) => s.name).join(', ')} chart`} className={cx(onPick && 'pickable')}
        onPointerMove={(e) => { const v = at(e); setHover(v); if (onPick && e.buttons) onPick(v) }} onPointerLeave={() => setHover(null)} onPointerDown={(e) => onPick?.(at(e))}>
        {niceTicks(y0, y1).map((t) => <g key={t}><line className="grid" x1={m.l} x2={m.l + w} y1={sy(t)} y2={sy(t)} /><text x={m.l - 8} y={sy(t) + 4} textAnchor="end">{y(t)}</text></g>)}
        {niceTicks(x0, x1, Math.max(2, Math.floor(w / 110))).map((t) => <text key={t} x={sx(t)} y={m.t + h + 16} textAnchor="middle">{x(t)}</text>)}
        {xLabel && <text x={m.l + w / 2} y={height - 3} textAnchor="middle">{xLabel}</text>}
        {series.map((s) => s.points.length > 0 && (
          <g key={s.name}>
            {s.area && <path d={`${path(s)}V${m.t + h}H${sx(s.points[0][0])}Z`} fill={SERIES[s.slot]} opacity={0.1} />}
            <path d={path(s)} fill="none" stroke={SERIES[s.slot]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {s.points.length === 1 && <circle cx={sx(s.points[0][0])} cy={sy(s.points[0][1])} r={4} fill={SERIES[s.slot]} />}
          </g>
        ))}
        {refLine && <g><line className="ref" x1={m.l} x2={m.l + w} y1={sy(refLine.y)} y2={sy(refLine.y)} /><text x={m.l + w} y={sy(refLine.y) - 5} textAnchor="end">{refLine.label} {y(refLine.y)}</text></g>}
        {cursor !== undefined && <line className="cursor" x1={sx(cursor)} x2={sx(cursor)} y1={m.t} y2={m.t + h} />}
        {markers.map((k) => <g key={k.label}><circle className="ring" cx={sx(k.x)} cy={sy(k.y)} r={5} fill={SERIES[k.slot]} /><text className="strong" x={sx(k.x) + (sx(k.x) > m.l + w * 0.7 ? -10 : 10)} y={sy(k.y) - 8} textAnchor={sx(k.x) > m.l + w * 0.7 ? 'end' : 'start'}>{k.label}</text></g>)}
        {hover !== null && <line className="crosshair" x1={sx(hover)} x2={sx(hover)} y1={m.t} y2={m.t + h} />}
        {hover !== null && series.map((s) => { if (!s.points.length) return null; const p = nearest(s, hover); return <circle key={s.name} className="ring" cx={sx(p[0])} cy={sy(p[1])} r={4} fill={SERIES[s.slot]} /> })}
      </svg>
      {hover !== null && (
        <div className="tip" style={sx(hover) > width / 2 ? { right: width - sx(hover) + 12 } : { left: sx(hover) + 12 }}>
          <span>{xLabel ? `${xLabel}: ` : ''}{x(hover)}</span>
          {series.map((s) => s.points.length > 0 && <div key={s.name}><i style={{ background: SERIES[s.slot] }} /><strong>{y(nearest(s, hover)[1])}</strong> {s.name}</div>)}
        </div>
      )}
      {yLabel && series.length === 1 && <div className="chart-caption">{yLabel}</div>}
    </div>
  )
}

export interface BarRow { label: string; sub?: string; values: { value: number; slot: number; name?: string }[]; tip?: ReactNode; onClick?: () => void }
/** Horizontal bars; several values per row form a group (pass `legend` names on each value). */
export function BarChart({ rows, format = compact, max }: { rows: BarRow[]; format?: (v: number) => string; max?: number }) {
  const top = max ?? Math.max(1, ...rows.flatMap((r) => r.values.map((v) => v.value)))
  const names = new Map(rows.flatMap((r) => r.values.filter((v) => v.name).map((v) => [v.name!, SERIES[v.slot]])))
  return (
    <div className="bars">
      {names.size > 1 && <Legend items={[...names].map(([name, color]) => ({ name, color }))} />}
      {rows.map((r, i) => (
        <div key={i} className={cx('bar-row', r.onClick && 'clickable')} onClick={r.onClick}>
          <div className="bar-label" title={r.label}>{r.label}{r.sub && <small>{r.sub}</small>}</div>
          <div className="bar-tracks">
            {r.values.map((v, j) => <div key={j} className="bar-track"><i style={{ width: `max(2px, calc((100% - 72px) * ${v.value / top}))`, background: SERIES[v.slot] }} /><span>{format(v.value)}</span></div>)}
          </div>
          {r.tip && <div className="tip">{r.tip}</div>}
        </div>
      ))}
    </div>
  )
}
export const Meter = ({ value, tone, label }: { value: number; tone?: 'good' | 'warning' | 'critical'; label: string }) => (
  <div className="meter" role="meter" aria-label={label} aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}><i className={tone} style={{ width: `${Math.min(1, Math.max(0, value)) * 100}%` }} /></div>
)
