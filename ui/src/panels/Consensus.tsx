import { useEffect, useMemo, useState } from 'react'
import { LineChart } from '../components/charts'
import { Badge, Button, Check, Field, Input, KV, Note, Section, Select, Slider, Stat, Stats, Toolbar } from '../components/ui'
import { EPOCH, init, MAX_SLOT, participation, partitionedAt, roles, run, SCENARIOS, side, statuses, tally, totalStake, weights, type Settings, type State, type Status } from './consensus-model'
import { Reorg } from './consensus-reorg'
import { BlockTree, STATUS } from './consensus-tree'
import './Consensus.css'

const newest = (cs: { epoch: number }[]) => Math.max(...cs.map((c) => c.epoch))

export default function Consensus() {
  const [seed, setSeed] = useState('1')
  const [scenario, setScenario] = useState(SCENARIOS[0])
  const [settings, setSettings] = useState<Settings>(SCENARIOS[0].settings)
  const [state, setState] = useState(() => init(1))
  const [playing, setPlaying] = useState(false)
  const [selected, setSelected] = useState<number | null>(null)

  const advance = (n: number) => setState((s) => run(s, scenario, settings, n))
  const reset = (next = scenario, nextSeed = seed) => {
    setPlaying(false)
    setSelected(null)
    setState(init(Number(nextSeed) || 0))
    setScenario(next)
    setSettings(next.settings)
  }
  useEffect(() => {
    if (!playing) return
    const t = setInterval(() => setState((s) => run(s, scenario, settings, 1)), 450)
    return () => clearInterval(t)
  }, [playing, scenario, settings])
  const over = state.slot >= MAX_SLOT
  useEffect(() => {
    if (over) setPlaying(false)
  }, [over])

  const status = useMemo(() => statuses(state), [state])
  const chart = useMemo(() => participation(state), [state])
  // What the next slot will use.
  const role = roles(state, settings)
  const split = settings.partition || partitionedAt(scenario, state.slot + 1)
  const slider = (key: 'offline' | 'adversarial' | 'latency', label: string, max: number, unit: string, stepBy = 1) => (
    <label className="consensus-slider">
      <span>{label}: <strong>{settings[key]}{unit}</strong></span>
      <Slider aria-label={label} min={0} max={max} step={stepBy} value={settings[key]} onValue={(v) => setSettings((s) => ({ ...s, [key]: v }))} />
    </label>
  )

  return (
    <div className="fill">
      <Toolbar>
        <div className="consensus-scenario"><Select aria-label="Scenario" value={scenario.id} onValue={(id) => reset(SCENARIOS.find((s) => s.id === id))} options={SCENARIOS.map((s) => ({ value: s.id, label: s.label }))} /></div>
        <Button kind="primary" icon={playing ? 'pause' : 'play'} disabled={over} onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</Button>
        <Button icon="stepFwd" disabled={playing || over} onClick={() => advance(1)}>Step slot</Button>
        <Button disabled={playing || over} onClick={() => advance(EPOCH)}>Step epoch</Button>
        <Button icon="refresh" onClick={() => reset()}>Reset</Button>
      </Toolbar>
      <div className="grow">
        <div className="pad">
          <Note><strong>A simplified model, not a real network.</strong> 32 validators, epochs of {EPOCH} slots, one vote per validator per epoch, LMD-GHOST fork choice, finality at two thirds of stake. No slashing, proposer boost, committee aggregation or inactivity leak, and none of the builders that bring the content of a block apart from its proposal since Glamsterdam. {scenario.hint}</Note>
          <div className="consensus-controls">
            {slider('offline', 'Offline stake', 80, '%', 5)}
            {slider('adversarial', 'Adversarial stake', 50, '%', 5)}
            {slider('latency', 'Maximum latency', 4, ' slots')}
            <Check checked={split} onValue={(v) => { if (!v) setScenario((s) => ({ ...s, partition: undefined })); setSettings((s) => ({ ...s, partition: v })) }}>Network partitioned</Check>
            <Field label="Seed" inline><Input mono type="number" value={seed} onValue={(v) => { setSeed(v); reset(scenario, v) }} /></Field>
          </div>
          <Stats>
            <Stat label="Slot" value={state.slot} sub={`epoch ${Math.floor(state.slot / EPOCH)}`} />
            <Stat label="Blocks" value={state.blocks.length - 1} sub={`${status.filter((s) => s === 'orphaned').length} orphaned`} />
            <Stat label="Justified epoch" value={newest(state.justified)} />
            <Stat label="Finalised epoch" value={newest(state.finalized)} />
          </Stats>
          <Section title="Block tree">
            <div className="legend">
              {(Object.keys(STATUS) as Status[]).map((k) => <span key={k}><i className={`consensus-key ${k}`}>{STATUS[k].mark}</i>{STATUS[k].label}</span>)}
              <span><i className="consensus-key-head" />Head</span>
            </div>
            <BlockTree state={state} status={status} selected={selected} onSelect={setSelected} />
            {state.slot === 0 && <div className="muted">Only the genesis block exists. Press Play or Step.</div>}
          </Section>
          <div className="cols">
            <Section title={selected === null ? 'Block' : `Block at slot ${state.blocks[selected].slot}`}>
              {selected === null ? <p className="muted">Select a block in the tree to see its votes and weight.</p> : <BlockInfo state={state} id={selected} status={status[selected]} />}
            </Section>
            <Section title="Participation per epoch">
              {chart.length ? (
                <LineChart yMin={0} yMax={100} height={170} xLabel="epoch" yLabel="Stake behind the leading checkpoint" x={(v) => (Number.isInteger(v) ? String(v) : '')} y={(v) => `${Math.round(v)}%`}
                  series={[{ name: 'Participation', slot: 0, points: chart }]} refLine={{ y: 200 / 3, label: 'two thirds' }} />
              ) : <p className="muted">The first figure appears when epoch 1 completes.</p>}
            </Section>
          </div>
          <Validators state={state} role={role} split={split} />
          <Reorg />
        </div>
      </div>
    </div>
  )
}

const percent = (n: number, total: number) => `${((n / total) * 100).toFixed(1)}%`

function BlockInfo({ state, id, status }: { state: State; id: number; status: Status }) {
  const b = state.blocks[id]
  const total = totalStake(state)
  const votes = state.attestations.filter((a) => a.head === id)
  const checkpoints = Array.from({ length: Math.floor(state.slot / EPOCH) }, (_, i) => tally(state, i + 1).filter((l) => l.target.block === id)).flat()
  return (
    <KV rows={[
      ['Status', STATUS[status].label],
      ['Proposer', b.proposer < 0 ? 'genesis' : `validator ${b.proposer}`],
      ['Parent', b.parent < 0 ? 'none' : `slot ${state.blocks[b.parent].slot}`],
      ['Fork-choice weight', <>{percent(weights(state)[id], total)} <span className="muted">of stake: latest votes for it or a descendant</span></>],
      ['Voted as head by', votes.length ? votes.map((a) => `v${a.validator} (slot ${a.slot})`).join(', ') : <span className="muted">nobody</span>],
      ...checkpoints.map((l) => [`Checkpoint, epoch ${l.target.epoch}`, `${percent(l.stake, total)} voted to justify it from epoch ${l.source.epoch}`] as [string, string]),
    ]} />
  )
}

function Validators({ state, role, split }: { state: State; role: ReturnType<typeof roles>; split: boolean }) {
  const total = totalStake(state)
  const latest = new Map(state.attestations.map((a) => [a.validator, a]))
  return (
    <Section title="Validator votes">
      <div className="consensus-scroll consensus-validators">
        <table className="table">
          <thead><tr><th>Validator</th><th className="num">Stake</th><th>Behaviour</th>{split && <th>Side</th>}<th>Latest head vote</th><th>Checkpoint vote</th></tr></thead>
          <tbody>
            {state.validators.map((v) => {
              const a = latest.get(v.id)
              return (
                <tr key={v.id}>
                  <td>v{v.id}</td>
                  <td className="num" title={percent(v.stake, total)}>{v.stake}</td>
                  <td><Badge tone={role[v.id] === 'honest' ? 'good' : role[v.id] === 'offline' ? 'warning' : 'critical'}>{role[v.id]}</Badge></td>
                  {split && <td>{side(v) ? 'B' : 'A'}</td>}
                  <td>{a ? `block ${state.blocks[a.head].slot}, cast at slot ${a.slot}` : <span className="muted">none yet</span>}</td>
                  <td>{a?.target ? `epoch ${a.target.epoch}: block ${state.blocks[a.target.block].slot}` : <span className="muted">{a ? 'none' : '—'}</span>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Section>
  )
}
