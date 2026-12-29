import { useMemo, useState } from 'react'
import { BarChart, LineChart } from '../components/charts'
import { Tabs } from '../components/ui'
import { int } from '../lib/format'
import { opClass } from '../lib/opcodes'
import type { Run } from './dbg-load'
import { sample } from './dbg-trace'

export function GasView({ run, i, seek }: { run: Run; i: number; seek: (i: number) => void }) {
  const [by, setBy] = useState<'class' | 'op'>('class')
  const points = useMemo(() => sample(run.used), [run])
  const rows = useMemo(() => {
    const m = new Map<string, { gas: number; count: number }>()
    for (const s of run.steps) {
      const k = by === 'class' ? opClass(s.op) : s.op
      const r = m.get(k) ?? { gas: 0, count: 0 }
      r.gas += s.selfGas
      r.count++
      m.set(k, r)
    }
    return [...m].sort((a, b) => b[1].gas - a[1].gas).slice(0, 10)
  }, [run, by])
  const next = (key: string) => {
    const is = (op: string) => (by === 'class' ? opClass(op) : op) === key
    let n = run.steps.findIndex((s, k) => k > i && is(s.op))
    if (n < 0) n = run.steps.findIndex((s) => is(s.op))
    if (n >= 0) seek(n)
  }
  return (
    <div className="cols dbg-gas">
      <section className="section">
        <header><h3>Gas used by step</h3><span className="muted">{int(run.used[i])} after this step</span></header>
        <LineChart series={[{ name: 'Gas used', slot: 0, points, area: true }]} cursor={i} onPick={(x) => seek(Math.round(x))} x={(v) => int(v + 1)} xLabel="Step" yMin={0} height={200} />
      </section>
      <section className="section">
        <header><h3>Where the gas went</h3><Tabs value={by} onValue={setBy} tabs={[{ id: 'class', label: 'By category' }, { id: 'op', label: 'Top opcodes' }]} /></header>
        <BarChart format={int} rows={rows.map(([k, r]) => ({ label: k, sub: `${int(r.count)}×`, values: [{ value: r.gas, slot: 0 }], onClick: () => next(k) }))} />
        <span className="muted dbg-hint">Click a bar to jump to its next occurrence. Execution gas only: the 21,000 base cost and calldata are not opcodes.{!!run.trace.skipped && ' Left-out steps are not counted here.'}</span>
      </section>
    </div>
  )
}
