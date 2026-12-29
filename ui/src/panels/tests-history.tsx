import { useMemo, useState } from 'react'
import { LineChart } from '../components/charts'
import { Empty, Field, Select } from '../components/ui'
import { clock, int } from '../lib/format'
import { useStore, type TestRun } from '../store'
import { msText, STATUS } from './tests-detail'
import { allTests, counts, gasOf, parseResult, type Test } from './tests-model'

const conditions = (r: TestRun) => Object.entries(r.opts).map(([k, v]) => `${k}=${v}`).join('  ')
const delta = (n: number) => (n > 0 ? `+${int(n)}` : int(n))

export function History() {
  const runs = useStore((s) => s.runs)
  const parsed = useMemo(() => runs.map((r) => allTests(parseResult(r.result))), [runs])
  const [a, setA] = useState<number>()
  const [b, setB] = useState<number>()
  if (!runs.length) return <Empty icon="clock" title="No runs yet">Every test run in this session is listed here so you can compare conditions.</Empty>
  // Selections are remembered by timestamp, which survives old runs being dropped.
  const find = (at: number | undefined, fallback: number) => {
    const i = runs.findIndex((r) => r.at === at)
    return i < 0 ? Math.max(0, fallback) : i
  }
  const ia = find(a, runs.length - 2), ib = find(b, runs.length - 1)
  const x = (v: number) => (Number.isInteger(v) ? `#${v}` : '')
  const options = runs.map((r, i) => ({ value: String(r.at), label: `#${i + 1} ${clock(r.at, true)} ${r.label}` }))
  return (
    <div className="pad">
      <div className="cols">
        <LineChart height={150} series={[{ name: 'Passing tests', slot: 0, points: parsed.map((t, i) => [i + 1, counts(t).Success]) }]} x={x} y={int} yMin={0} yLabel="Passing tests" />
        <LineChart height={150} series={[{ name: 'Duration', slot: 1, points: runs.map((r, i) => [i + 1, r.ms]) }]} x={x} y={msText} yMin={0} yLabel="Duration" />
      </div>
      <div className="tests-scroll">
        <table className="table">
          <thead><tr><th>#</th><th>Run</th><th className="num">Passed</th><th className="num">Failed</th><th className="num">Skipped</th><th className="num">Time</th></tr></thead>
          <tbody>
            {runs.map((r, i) => {
              const c = counts(parsed[i])
              return (
                <tr key={r.at}>
                  <td>{i + 1}</td>
                  <td>{r.label} <span className="muted">{clock(r.at, true)}</span><div className="muted tests-conditions">{conditions(r)}</div></td>
                  <td className="num">{c.Success}</td><td className="num">{c.Failure}</td><td className="num">{c.Skipped}</td>
                  <td className="num nowrap">{msText(r.ms)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {runs.length < 2 ? <p className="muted">Run again, with different conditions if you like, to compare two runs.</p> : (
        <>
          <div className="row end">
            <div className="tests-grow"><Field label="Compare run"><Select value={String(runs[ia].at)} onValue={(v) => setA(Number(v))} options={options} /></Field></div>
            <div className="tests-grow"><Field label="With run"><Select value={String(runs[ib].at)} onValue={(v) => setB(Number(v))} options={options} /></Field></div>
          </div>
          <Compare a={parsed[ia]} b={parsed[ib]} na={ia + 1} nb={ib + 1} />
        </>
      )}
    </div>
  )
}

function Compare({ a, b, na, nb }: { a: Test[]; b: Test[]; na: number; nb: number }) {
  const left = new Map(a.map((t) => [t.id, t])), right = new Map(b.map((t) => [t.id, t]))
  const rows = [...new Set([...left.keys(), ...right.keys()])]
    .map((id) => {
      const p = left.get(id), q = right.get(id)
      const gp = p && gasOf(p), gq = q && gasOf(q)
      return { id, t: (q ?? p)!, p, q, gp, gq, d: gp !== undefined && gq !== undefined ? gq - gp : undefined }
    })
    // Status changes first, then the largest gas movements.
    .sort((x, y) => Number(y.p?.status !== y.q?.status) - Number(x.p?.status !== x.q?.status) || Math.abs(y.d ?? 0) - Math.abs(x.d ?? 0))
  const word = (t?: Test) => (t ? STATUS[t.status].word : 'Not run')
  return (
    <div className="tests-scroll">
      <table className="table">
        <thead><tr><th>Test</th><th>Status</th><th className="num">Gas #{na}</th><th className="num">Gas #{nb}</th><th className="num">Change</th></tr></thead>
        <tbody>
          {rows.map(({ id, t, p, q, gp, gq, d }) => (
            <tr key={id}>
              <td className="tests-wrap">{t.contract}.{t.name.replace(/\(.*/, '')}</td>
              <td className="nowrap">{p?.status === q?.status ? <span className="muted">{word(q)}</span> : <b>{word(p)} → {word(q)}</b>}</td>
              <td className="num">{gp === undefined ? '—' : int(gp)}</td>
              <td className="num">{gq === undefined ? '—' : int(gq)}</td>
              <td className="num nowrap">{d === undefined ? '—' : d === 0 ? '0' : `${delta(d)}${gp ? ` (${d > 0 ? '+' : ''}${((d / gp) * 100).toFixed(1)}%)` : ''}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
