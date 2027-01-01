import { useState } from 'react'
import { LineChart } from '../components/charts'
import { Icon } from '../components/Icon'
import { Button, Empty, ErrorBox, Field, Hash, Input, Select } from '../components/ui'
import { int } from '../lib/format'
import { msText, StatusBadge } from './tests-detail'
import type { Test } from './tests-model'
import { cancel, sweep, useTests } from './tests-state'

export function Campaign({ tests }: { tests: Test[] }) {
  const s = useTests((x) => x.sweep)
  const running = useTests((x) => x.running || x.campaigning)
  const selected = useTests((x) => x.selected)
  const stopping = useTests((x) => x.stopping)
  const targets = tests.filter((t) => (t.kind === 'fuzz' || t.kind === 'invariant') && !t.handler)
  const [picked, setPicked] = useState<string>()
  const [n, setN] = useState('5')
  const target = targets.find((t) => t.id === (picked ?? selected)) ?? targets[0] ?? s?.target
  const seeds = Number(n)
  const valid = Number.isInteger(seeds) && seeds >= 1 && seeds <= 100

  if (!target) return <Empty icon="flask" title="No fuzz or invariant test">Run the tests first; a seed sweep reruns one fuzz or invariant test with different seeds.</Empty>

  const rows = s?.rows ?? []
  const fuzz = s?.target.kind === 'fuzz'
  const failed = rows.filter((r) => r.status === 'Failure')
  const points = (f: (r: (typeof rows)[number]) => number | undefined) => rows.flatMap((r, i): [number, number][] => (f(r) === undefined ? [] : [[i + 1, f(r)!]]))
  const series = fuzz
    ? [{ name: 'Mean gas', slot: 0, points: points((r) => r.mean) }, { name: 'Median gas', slot: 1, points: points((r) => r.median) }]
    : [{ name: 'Reverted calls', slot: 0, points: points((r) => r.reverts) }]
  return (
    <div className="pad">
      <div className="row end">
        <div className="tests-grow">
          <Field label="Test">
            <Select value={target.id} onValue={setPicked} disabled={s?.running} options={(targets.length ? targets : [target]).map((t) => ({ value: t.id, label: `${t.contract}.${t.fn} (${t.kind})` }))} />
          </Field>
        </div>
        <div className="tests-narrow">
          <Field label="Seeds" error={valid ? undefined : '1 to 100'}><Input inputMode="numeric" value={n} onValue={setN} disabled={s?.running} /></Field>
        </div>
        {s?.running
          ? <Button icon="stop" disabled={stopping} onClick={cancel}>Stop sweep</Button>
          : <Button kind="primary" icon="play" disabled={!valid || !!running} onClick={() => void sweep(target, seeds)}>Run seed sweep</Button>}
      </div>
      {!s && <p className="muted">Runs the chosen test once per random seed, one after another, with the current conditions. Forge replays a saved counterexample before generating new cases, so after the first failure later seeds repeat it until <span className="mono">cache/fuzz</span> or <span className="mono">cache/invariant</span> is deleted.</p>}
      {s && (
        <>
          <div role="status">
            <b>{s.target.contract}.{s.target.fn}</b>: {rows.length} of {s.total} seeds{s.running ? ' done, running…' : rows.length < s.total ? ' run before stopping' : ' run'}, {failed.length ? `${failed.length} failed` : 'none failed'}
          </div>
          {s.error && <ErrorBox error={s.error} />}
          {failed.length > 0 && <div className="note warning">Failing seeds: <span className="mono tests-wrap">{failed.map((r) => r.seed).join(', ')}</span>{fuzz && failed.some((r) => !r.runs) && <div className="muted">0 runs: the first case failed, or Forge replayed a counterexample saved in cache/fuzz.</div>}</div>}
          {series.some((x) => x.points.length) && (
            <LineChart series={series.filter((x) => x.points.length)} x={(v) => (Number.isInteger(v) ? String(v) : '')} y={int} xLabel="Seed number" yLabel={fuzz ? 'Gas' : 'Reverted calls'}
              markers={rows.flatMap((r, i) => (r.status === 'Failure' && !fuzz && r.reverts !== undefined ? [{ x: i + 1, y: r.reverts, label: `#${i + 1} failed`, slot: 1 }] : []))} />
          )}
          {rows.length > 0 && (
            <div className="tests-scroll">
              <table className="table">
                <thead><tr><th>#</th><th>Result</th><th>Seed</th><th className="num">Runs</th><th className="num">{fuzz ? 'Mean gas' : 'Calls'}</th><th className="num">{fuzz ? 'Median gas' : 'Reverts'}</th><th className="num">Time</th></tr></thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={r.seed} title={r.reason}>
                      <td>{i + 1}</td>
                      <td><StatusBadge as={r.nothing ? 'Nothing' : r.status} /></td>
                      <td><Hash value={r.seed} label={false} /></td>
                      <td className="num">{r.runs === undefined ? '—' : int(r.runs)}</td>
                      <td className="num">{(fuzz ? r.mean : r.calls) === undefined ? '—' : int((fuzz ? r.mean : r.calls)!)}</td>
                      <td className="num">{(fuzz ? r.median : r.reverts) === undefined ? '—' : int((fuzz ? r.median : r.reverts)!)}</td>
                      <td className="num nowrap">{msText(r.ms)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {s.running && <div className="row muted"><span className="spinner" /><Icon name="clock" size={12} />Seed {rows.length + 1}</div>}
        </>
      )}
    </div>
  )
}
