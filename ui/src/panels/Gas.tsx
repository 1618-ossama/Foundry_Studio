import { useEffect, useState } from 'react'
import { call } from '../backend'
import { BarChart, Meter, SERIES } from '../components/charts'
import { Badge, Button, Check, Empty, ErrorBox, Field, Input, Note, Section, Select, Stat, Stats, Tabs } from '../components/ui'
import { dateTime, errText, int } from '../lib/format'
import { ahead, CHOICES, forgeRules, today, upgrade, UPGRADES } from '../lib/upgrades'
import { openPanel, toast, useStore } from '../store'
import {
  codeLimit, compare, contractName, defaultSelection, describeConditions, percent, related, roughly, oldStoreKey, otherForge, sharedFunctions, storeKey,
  type Baseline, type Conditions, type GasContract, type Measurement, type Metric,
} from './gas-model'
import './Gas.css'

type Tab = 'overview' | 'implementations' | 'compare'
const METRICS: Metric[] = ['mean', 'median', 'min', 'max']

const measure = async (conditions: Conditions): Promise<Measurement> => {
  const data = await call<GasContract[]>('forge.gas', conditions)
  const { tools } = await call<{ tools: { name: string; version: string | null }[] }>('toolchain.status')
  return { at: Date.now(), conditions, data, forge: tools.find((t) => t.name === 'forge')?.version ?? undefined }
}

export default function Gas() {
  const project = useStore((s) => s.project)
  if (!project) {
    return <Empty icon="gas" title="No project open"><p>Gas is measured by running a project's tests.</p><Button kind="primary" icon="folderOpen" onClick={() => openPanel('home', 'develop')}>Open a project</Button></Empty>
  }
  return <GasView key={project.root} name={project.name} />
}

function GasView({ name }: { name: string }) {
  const [runs, setRuns] = useState('')
  const [viaIr, setViaIr] = useState(false)
  const [evm, setEvm] = useState('')
  const [filter, setFilter] = useState('')
  const [tab, setTab] = useState<Tab>('overview')
  const [metric, setMetric] = useState<Metric>('mean')
  const [result, setResult] = useState<Measurement>()
  const [error, setError] = useState<{ message: string; detail?: string }>()
  const [busy, setBusy] = useState(false)

  const conditions = (): Conditions => {
    if (runs.trim() && !/^\d{1,9}$/.test(runs.trim())) throw new Error('Optimizer runs must be a whole number, or empty to use the project setting.')
    return { optimizerRuns: runs.trim() ? Number(runs) : undefined, viaIr: viaIr || undefined, ...(evm && forgeRules(evm)), matchContract: filter.trim() || undefined }
  }
  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    try {
      await f()
    } catch (e) {
      setError({ message: `${errText(e)}. Fix the build or test failure (see Problems), or relax the conditions, then measure again.`, detail: (e as { detail?: string }).detail })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fill">
      <div className="gas-conditions">
        <Button kind="primary" icon="play" disabled={busy} onClick={() => run(async () => setResult(await measure(conditions())))}>Measure gas</Button>
        <Field label="Optimizer runs"><Input value={runs} onValue={setRuns} placeholder="project" inputMode="numeric" /></Field>
        <Field label="EVM version"><Select value={evm} onValue={setEvm} options={[{ value: '', label: 'project' }, ...CHOICES]} /></Field>
        <Field label="Test contract filter"><Input value={filter} onValue={setFilter} placeholder="all tests" /></Field>
        <Check checked={viaIr} onValue={setViaIr}>via-IR</Check>
        {upgrade(evm)?.experimental && <p className="muted gas-note">Compilers do not build for {evm} yet: your code runs as it is, under its rules.</p>}
      </div>
      <Tabs value={tab} onValue={setTab} tabs={[{ id: 'overview', label: 'Overview' }, { id: 'implementations', label: 'Implementations' }, { id: 'compare', label: 'Compare' }]} />
      <div className="grow pad">
        {error && <ErrorBox error={error.message} detail={error.detail} />}
        {busy && <div className="row muted" role="status"><span className="spinner" />Running tests with a gas report…</div>}
        {!result && !busy && tab !== 'compare' && <Empty icon="gas" title="No measurement yet"><p>Measure gas runs <code>forge test --gas-report</code>. Only contracts your tests call appear.</p></Empty>}
        {result && tab !== 'compare' && (
          <div className="row">
            <span className="muted">Measured with {describeConditions(result.conditions)}</span>
            <span className="spacer" />
            <label className="row"><span className="muted">Metric</span><select className="input gas-metric" value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>{METRICS.map((m) => <option key={m}>{m}</option>)}</select></label>
          </div>
        )}
        {result && result.data.length > 0 && tab !== 'compare' && roughly(result) && <Note tone="warning">{roughly(result)}</Note>}
        {result && !result.data.length && <Empty title="No gas data"><p>No tests matched, or none of them call a project contract.</p></Empty>}
        {result && result.data.length > 0 && tab === 'overview' && <Overview data={result.data} metric={metric} limit={codeLimit(result.conditions)} />}
        {result && result.data.length > 0 && tab === 'implementations' && <Implementations data={result.data} metric={metric} />}
        {/* Kept mounted so a comparison survives a tab switch. */}
        <div className={tab === 'compare' ? 'stack' : 'gas-off'}>
          <Compare project={name} current={result} metric={metric} busy={busy} run={run} conditions={conditions} />
        </div>
      </div>
    </div>
  )
}

type Column = 'name' | 'calls' | Metric
const COLUMNS: Column[] = ['name', 'calls', 'min', 'mean', 'median', 'max']

function Overview({ data, metric, limit }: { data: GasContract[]; metric: Metric; limit: number }) {
  const [chosen, setChosen] = useState('')
  const [sort, setSort] = useState<{ by: Column; down: boolean }>({ by: 'mean', down: true })
  const c = data.find((x) => x.contract === chosen) ?? data[0]
  const rows = Object.entries(c.functions).map(([fn, g]) => ({ name: fn, ...g }))
  const sorted = [...rows].sort((a, b) => (sort.by === 'name' ? a.name.localeCompare(b.name) : a[sort.by] - b[sort.by]) * (sort.down ? -1 : 1))
  const share = c.deployment.size / limit
  return (
    <>
      <Field label="Contract"><Select value={c.contract} onValue={setChosen} options={data.map((x) => ({ value: x.contract, label: `${contractName(x.contract)} — ${x.contract.split(':')[0]}` }))} /></Field>
      <Stats>
        <Stat label="Deployment gas" value={int(c.deployment.gas)} />
        <Stat label="Deployed size" value={`${int(c.deployment.size)} B`} sub={`${(share * 100).toFixed(1)}% of the ${int(limit)} B limit`} />
      </Stats>
      <div className="stack gas-limit">
        <Meter value={share} label="Deployed size against the contract size limit" tone={share > 1 ? 'critical' : share > 0.9 ? 'warning' : undefined} />
        {share > 1 && <Badge tone="critical">Over the size limit: cannot be deployed</Badge>}
      </div>
      <Section title={`Gas by function (${metric})`}>
        <BarChart format={int} rows={[...rows].sort((a, b) => b[metric] - a[metric]).map((r) => ({ label: r.name, values: [{ value: r[metric], slot: 0 }] }))} />
      </Section>
      <div className="gas-scroll">
        <table className="table">
          <thead>
            <tr>
              {COLUMNS.map((col) => (
                <th key={col} className={col === 'name' ? undefined : 'num'} aria-sort={sort.by === col ? (sort.down ? 'descending' : 'ascending') : 'none'}>
                  <button type="button" className="gas-sort" onClick={() => setSort({ by: col, down: sort.by === col ? !sort.down : col !== 'name' })}>
                    {col === 'name' ? 'Function' : col[0].toUpperCase() + col.slice(1)}{sort.by === col ? (sort.down ? ' ↓' : ' ↑') : ''}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.name}><td className="mono">{r.name}</td>{COLUMNS.slice(1).map((col) => <td key={col} className="num">{int(r[col as Metric])}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

/** Five fixed slots: a contract keeps its colour for as long as it stays selected. */
function Implementations({ data, metric }: { data: GasContract[]; metric: Metric }) {
  const candidates = related(data)
  const [picked, setPicked] = useState<(string | null)[] | null>(null)
  const [base, setBase] = useState('')
  const slots = picked ?? Array.from({ length: 5 }, (_, i) => defaultSelection(data)[i] ?? null)
  const chosen = slots.flatMap((id, slot) => {
    const c = data.find((x) => x.contract === id)
    return c ? [{ ...c, slot, name: contractName(c.contract) }] : []
  })
  const toggle = (id: string) => {
    const next = [...slots]
    const at = next.indexOf(id)
    if (at >= 0) next[at] = null
    else {
      const free = next.findIndex((s) => !chosen.some((c) => c.contract === s))
      if (free < 0) return toast('info', 'Five contracts at most. Clear one first.')
      next[free] = id
    }
    setPicked(next)
  }
  if (!candidates.length) return <Empty title="Nothing to compare"><p>No two measured contracts share a function signature. Write alternative implementations of one interface and call each from a test.</p></Empty>
  const baseline = chosen.find((c) => c.contract === base) ?? [...chosen].sort((a, b) => a.name.localeCompare(b.name))[0]
  const functions = sharedFunctions(chosen)
  return (
    <>
      <fieldset className="gas-picks">
        <legend>Contracts (up to 5)</legend>
        {candidates.map((id) => <Check key={id} checked={slots.includes(id)} onValue={() => toggle(id)}>{contractName(id)}</Check>)}
      </fieldset>
      {chosen.length < 2 || !functions.length ? <Empty title="Pick two contracts that share a function" /> : (
        <>
          <Section title={`Gas by shared function (${metric})`}>
            <BarChart format={int} rows={functions.map((f) => ({
              label: f,
              values: chosen.filter((c) => f in c.functions).map((c) => ({ value: c.functions[f][metric], slot: c.slot, name: c.name })),
            }))} />
          </Section>
          <Field label="Baseline"><Select value={baseline.contract} onValue={setBase} options={chosen.map((c) => ({ value: c.contract, label: c.name }))} /></Field>
          <div className="gas-scroll">
            <table className="table">
              <thead><tr><th>Function</th>{chosen.map((c) => <th key={c.contract} className="num"><i className="gas-swatch" style={{ background: SERIES[c.slot] }} />{c.name}</th>)}</tr></thead>
              <tbody>
                {[...functions, null, undefined].map((f) => {
                  const value = (c: GasContract) => (f === null ? c.deployment.gas : f === undefined ? c.deployment.size : c.functions[f]?.[metric])
                  const from = value(baseline)
                  return (
                    <tr key={String(f)}>
                      <td className={f ? 'mono' : undefined}>{f ?? (f === null ? 'deployment gas' : 'deployed size (bytes)')}</td>
                      {chosen.map((c) => {
                        const v = value(c)
                        const p = v === undefined || from === undefined ? 0 : percent(from, v)
                        return (
                          <td key={c.contract} className="num">
                            {v === undefined ? <span className="muted">—</span> : int(v)}
                            <small className={p < 0 ? 'good' : p > 0 ? 'bad' : 'muted'}>
                              {c === baseline ? 'baseline' : v === undefined || from === undefined ? '' : p === 0 ? 'same' : `${p < 0 ? 'saves' : 'costs'} ${Math.abs(p).toFixed(1)}%${p > 0 ? ' more' : ''}`}
                            </small>
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  )
}

function Compare({ project, current, metric, busy, run, conditions }: {
  project: string; current?: Measurement; metric: Metric; busy: boolean
  run: (f: () => Promise<void>) => Promise<void>; conditions: () => Conditions
}) {
  const [saved, setSaved] = useState<Baseline[]>([])
  const [label, setLabel] = useState('')
  const [chosen, setChosen] = useState('')
  const [a, setA] = useState('1')
  const [b, setB] = useState('10000')
  const [pair, setPair] = useState<[Measurement, Measurement]>()
  const coming = ahead() ?? today(), previous = UPGRADES[UPGRADES.indexOf(coming) - 1]
  const [from, setFrom] = useState(previous.id)
  const [to, setTo] = useState(coming.id)
  const [upgraded, setUpgraded] = useState<[Measurement, Measurement]>()
  const key = storeKey(project)

  useEffect(() => {
    let live = true
    const read = (key: string) => call<{ baselines: Baseline[] } | null>('store.get', { key })
    // Before, long paths were cut off, and two projects could share a key.
    const old = async () => (oldStoreKey(project) === key ? null : { baselines: ((await read(oldStoreKey(project)))?.baselines ?? []).map((b) => ({ ...b, unsure: true })) })
    read(key).then((v) => v ?? old()).then((v) => live && setSaved(v?.baselines ?? []), (e) => live && toast('error', `Saved baselines could not be read: ${errText(e)}`))
    return () => { live = false }
  }, [key])
  const persist = async (baselines: Baseline[]) => {
    await call('store.set', { key, value: { baselines } })
    setSaved(baselines)
  }
  const base = saved.find((x) => x.name === chosen) ?? saved[saved.length - 1]
  const save = async () => {
    const name = label.trim() || `Baseline ${saved.length + 1}`
    await persist([...saved.filter((x) => x.name !== name), { ...current!, name }])
    setChosen(name)
    setLabel('')
  }
  const both = () => run(async () => {
    if (![a, b].every((x) => /^\d{1,9}$/.test(x.trim()))) throw new Error('Both optimizer run counts must be whole numbers')
    const first = await measure({ ...conditions(), optimizerRuns: Number(a) })
    setPair([first, await measure({ ...conditions(), optimizerRuns: Number(b) })])
  })
  // The same code on both sides, so that nothing but the rules is different.
  const across = () => run(async () => {
    const { evmVersion: _, ...rest } = conditions()
    const first = await measure({ ...rest, hardfork: from })
    setUpgraded([first, await measure({ ...rest, hardfork: to })])
  })

  return (
    <>
      <Section title="Against a saved baseline">
        <div className="row end gas-pair">
          <Field label="Name for the current measurement"><Input value={label} onValue={setLabel} placeholder={`Baseline ${saved.length + 1}`} /></Field>
          <Button icon="save" disabled={!current?.data.length} onClick={save}>Save as baseline</Button>
        </div>
        {!current && <p className="muted">Measure gas first to save or compare a measurement.</p>}
        {!base ? <p className="muted">No baselines saved for this project.</p> : (
          <>
            <div className="row end gas-pair">
              <Field label="Baseline"><Select value={base.name} onValue={setChosen} options={saved.map((x) => x.name)} /></Field>
              <Button kind="ghost" icon="trash" aria-label={`Delete baseline ${base.name}`} title="Delete baseline" onClick={() => persist(saved.filter((x) => x !== base))} />
            </div>
            <p className="muted">Saved {dateTime(base.at)} with {describeConditions(base.conditions)}</p>
            {base.unsure && <Note tone="warning">This baseline may be of another project: projects with long, similar paths used to share theirs. Delete it if the figures do not fit.</Note>}
            {current && otherForge(base, current) && <Note tone="warning">{otherForge(base, current)}</Note>}
            {current && <Deltas before={base} after={current} metric={metric} labels={[base.name, 'current']} />}
          </>
        )}
      </Section>
      <Section title="Before and after an upgrade">
        <div className="row end gas-pair">
          <Field label="Rules before"><Select value={from} onValue={setFrom} options={CHOICES} /></Field>
          <Field label="Rules after"><Select value={to} onValue={setTo} options={CHOICES} /></Field>
          <Button icon="swap" disabled={busy || from === to} onClick={across}>Run under both and compare</Button>
        </div>
        <p className="muted">Runs the same code under the rules of both. Conditions above apply, but for the EVM version.</p>
        {upgraded && <>
          {roughly(upgraded[1]) && <Note tone="warning">{roughly(upgraded[1])}</Note>}
          <Deltas before={upgraded[0]} after={upgraded[1]} metric={metric} labels={[upgraded[0].conditions.hardfork!, upgraded[1].conditions.hardfork!]} />
        </>}
      </Section>
      <Section title="Between two optimizer settings">
        <div className="row end gas-pair">
          <Field label="Runs A"><Input value={a} onValue={setA} inputMode="numeric" /></Field>
          <Field label="Runs B"><Input value={b} onValue={setB} inputMode="numeric" /></Field>
          <Button kind={current ? undefined : 'primary'} icon="swap" disabled={busy} onClick={both}>Run both and compare</Button>
        </div>
        <p className="muted">The other conditions above apply to both runs.</p>
        {pair && <Deltas before={pair[0]} after={pair[1]} metric={metric} labels={[`runs ${int(pair[0].conditions.optimizerRuns!)}`, `runs ${int(pair[1].conditions.optimizerRuns!)}`]} />}
      </Section>
    </>
  )
}

function Deltas({ before, after, metric, labels }: { before: Measurement; after: Measurement; metric: Metric; labels: [string, string] }) {
  const all = compare(before.data, after.data, metric)
  const changed = all.filter((d) => d.delta !== 0)
  if (!all.length) return <p className="muted">The two measurements have no contracts in common.</p>
  return (
    <>
      <p>{changed.length ? `${changed.length} changed, ${all.length - changed.length} unchanged (${metric})` : `No change in any of ${all.length} values (${metric})`}</p>
      {changed.length > 0 && (
        <div className="gas-scroll">
          <table className="table">
            <thead><tr><th>Contract and item</th><th className="num">{labels[0]}</th><th className="num">{labels[1]}</th><th className="num">Change</th></tr></thead>
            <tbody>
              {changed.map((d) => (
                <tr key={`${d.contract} ${d.item}`}>
                  <td>{contractName(d.contract)}<small className="gas-item mono">{d.item}</small></td>
                  <td className="num">{int(d.before)}</td>
                  <td className="num">{int(d.after)}</td>
                  <td className="num">
                    <Badge tone={d.delta > 0 ? 'warning' : 'good'}>{d.delta > 0 ? 'increase' : 'decrease'}</Badge>
                    <small className="gas-item">{d.delta > 0 ? '+' : '−'}{int(Math.abs(d.delta))} ({Math.abs(percent(d.before, d.after)).toFixed(1)}%)</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
