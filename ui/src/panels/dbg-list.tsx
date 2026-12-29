import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export const ROW = 21

/** Fixed-row-height windowed list; only the visible rows exist in the DOM. */
export function VirtualList({ count, row, follow, label, className }: { count: number; row: (i: number) => ReactNode; follow?: number; label: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 400 })
  useLayoutEffect(() => {
    const el = ref.current!
    const ro = new ResizeObserver(() => setView({ top: el.scrollTop, height: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  useEffect(() => {
    const el = ref.current!
    if (follow === undefined || !el.clientHeight) return
    const y = follow * ROW
    if (y < el.scrollTop + ROW || y > el.scrollTop + el.clientHeight - 2 * ROW) el.scrollTop = y - el.clientHeight / 3
  }, [follow, count, view.height])
  const first = Math.max(0, Math.floor(view.top / ROW) - 8)
  const last = Math.min(count, Math.ceil((view.top + view.height) / ROW) + 8)
  return (
    <div ref={ref} className={`dbg-vlist ${className ?? ''}`} aria-label={label} onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}>
      <div style={{ height: count * ROW, position: 'relative' }}>
        <div style={{ position: 'absolute', top: first * ROW, left: 0, right: 0 }}>
          {Array.from({ length: Math.max(0, last - first) }, (_, k) => row(first + k))}
        </div>
      </div>
    </div>
  )
}
