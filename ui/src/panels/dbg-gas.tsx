import { useMemo, useState } from 'react'
import { BarChart, LineChart } from '../components/charts'
import { Tabs } from '../components/ui'
import { int } from '../lib/format'
import type { Step } from '../lib/evm'
import { opClass } from '../lib/opcodes'
import type { Run } from './dbg-load'
import { sample } from './dbg-trace'

/** What the gas of a step went to. What the end of a call costs is not the price of its last instruction. */
const category = (s: Step) => (s.error && s.selfGas > s.gasCost ? 'lost in a failure' : s.op === 'RETURN' && s.stateGas >= 0 && s.selfGas > s.gasCost ? 'new code' : opClass(s.op))

/** What the steps do not show: what a transaction pays before the first one, and what it gets back at the end. */
function Rest({ run: { before, used, trace, to } }: { run: Run }) {
  if (!before || trace.truncated) return null
  const more = trace.gas - before - used[used.length - 1]
  return (
    <p className="muted dbg-hint">
      {int(before)} gas were paid before the first step, for the base cost{to ? ' and the calldata' : ', the init code and the new account'}.
      {more < 0 && ` ${int(-more)} were given back at the end for storage that was cleared or reset.`}
      {more > 0 && ` ${int(more)} were added at the end, as so much calldata has a minimum price.`}
      {' '}With the steps, that makes the {int(trace.gas)} gas of the transaction.
    </p>
  )
}

export function GasView({ run, i, seek }: { run: Run; i: number; seek: (i: number) => void }) {
  const [by, setBy] = useState<'class' | 'op'>('class')
  const points = useMemo(() => sample(run.used), [run])
  const rows = useMemo(() => {
    const m = new Map<string, { gas: number; state: number; count: number }>()
    for (const s of run.steps) {
      const k = by === 'class' ? category(s) : s.op
      const r = m.get(k) ?? { gas: 0, state: 0, count: 0 }
      r.gas += s.selfGas - s.stateGas
      r.state += s.stateGas
      r.count++
      m.set(k, r)
    }
    return [...m].sort(([, a], [, b]) => b.gas + Math.abs(b.state) - a.gas - Math.abs(a.state)).slice(0, 10)
  }, [run, by])
  const apart = rows.some(([, r]) => r.state)
  const next = (key: string) => {
    const is = (s: Step) => (by === 'class' ? category(s) : s.op) === key
    let n = run.steps.findIndex((s, k) => k > i && is(s))
    if (n < 0) n = run.steps.findIndex(is)
    if (n >= 0) seek(n)
  }
  return (
    <div className="cols dbg-gas">
      <section className="section">
        <header><h3>Gas used by step</h3><span className="muted">{int(run.used[i])} after this step</span></header>
        <LineChart series={[{ name: 'Gas used', slot: 0, points, area: true }]} cursor={i} onPick={(x) => seek(Math.round(x))} x={(v) => int(v + 1)} xLabel="Step" yMin={0} height={200} />
        <Rest run={run} />
      </section>
      <section className="section">
        <header><h3>Where the gas went</h3><Tabs value={by} onValue={setBy} tabs={[{ id: 'class', label: 'By category' }, { id: 'op', label: 'Top opcodes' }]} /></header>
        <BarChart format={int} rows={rows.map(([k, r]) => ({ label: k, sub: `${int(r.count)}×`, values: [{ value: r.gas, slot: 0, name: apart ? 'Execution' : undefined }, ...(r.state ? [{ value: r.state, slot: 1, name: 'New state' }] : [])], onClick: () => next(k) }))} />
        <span className="muted dbg-hint">Click a bar to jump to its next occurrence.{apart && ' Gas for new state pays for what stays on the chain, and comes back where that is undone.'}{!!run.trace.skipped && ' Left-out steps are not counted here.'}</span>
      </section>
    </div>
  )
}
