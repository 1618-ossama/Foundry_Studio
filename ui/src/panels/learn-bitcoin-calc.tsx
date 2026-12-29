// The chance of a reversal and the difficulty rule. All but the last view need no node.
import { useState } from 'react'
import { LineChart } from '../components/charts'
import { Badge, Button, Field, Input, KV, Note, Select, Stat, Stats } from '../components/ui'
import * as b from '../lib/bitcoin-learn'
import { int } from '../lib/format'
import { ask } from './bitcoin-state'
import { useRun } from './learn-common'
import { Chain, useChainRun } from './learn-bitcoin-node'
import { Run, Table } from './learn-bitcoin-coins'
import type { LabView } from './learn-labs'

const fail = (m: string): never => { throw new Error(m) }
const percent = (p: number) => (p >= 0.0001 ? `${(p * 100).toFixed(p < 0.01 ? 3 : 2)}%` : `${(p * 100).toPrecision(2)}%`)

const OddsView: LabView = ({ onResult }) => {
  const [share, setShare] = useState('30'), [limit, setLimit] = useState('0.1')
  const [out, setOut] = useState<{ q: number; z: number; limit: number }>()
  const { run, box } = useRun()
  const go = () => run(async () => {
    setOut(undefined)
    const q = Number(share) / 100, l = Number(limit) / 100
    if (!(q > 0 && q <= 0.45)) fail('Choose a share from 1 to 45 percent. From 50 percent on, the attacker always catches up.')
    if (!(l >= 0.000001 && l < 1)) fail('Choose a risk from 0.0001 to 99 percent.')
    const z = b.blocksNeeded(q, l)
    setOut({ q, z, limit: l })
    onResult({ blocks: String(z) })
  })
  const to = out && Math.max(10, Math.min(out.z + 2, 400))
  const step = to && Math.max(1, Math.ceil(to / 12))
  return (
    <div className="stack">
      <div className="row end">
        <div className="learn-narrow"><Field label="Attacker's share (%)"><Input mono value={share} onValue={setShare} /></Field></div>
        <div className="learn-narrow"><Field label="Accepted risk (%)"><Input mono value={limit} onValue={setLimit} /></Field></div>
      </div>
      <Run busy={false} onClick={go}>Calculate</Run>
      {box}
      {out && to && step && (
        <>
          <Note>A model: the attacker's share stays the same and the calculation of the paper is an approximation.</Note>
          <Stats><Stat label="Blocks to wait" value={out.z} sub={`for a risk below ${percent(out.limit)}`} /><Stat label="About" value={out.z < 12 ? `${out.z * 10} minutes` : `${(out.z / 6).toFixed(1)} hours`} sub="at 10 minutes a block" /></Stats>
          <LineChart yLabel="Chance that the attacker catches up, percent" xLabel="Blocks on top" x={(v) => String(Math.round(v))} y={(v) => `${v}%`} yMin={0}
            series={[{ name: 'Chance', slot: 0, points: Array.from({ length: to + 1 }, (_, z) => [z, b.catchUp(out.q, z) * 100]) }]} />
          <div className="btcl-scroll"><Table head={['Blocks on top', 'Chance of catching up']} rows={[...new Set([...Array.from({ length: Math.floor(to / step) + 1 }, (_, i) => i * step), out.z])].sort((x, y) => x - y).map((z) => [z, percent(b.catchUp(out.q, z))])} /></div>
        </>
      )}
    </div>
  )
}

// Retargets of the main network, as in the tests of Bitcoin Core. `bits` is what the chain used next.
const REAL = [
  { block: 32256, bits: 0x1d00ffff, first: 1261130161, last: 1262152739, next: 0x1d00d86a },
  { block: 2016, bits: 0x1d00ffff, first: 1231006505, last: 1233061996, next: 0x1d00ffff },
  { block: 68544, bits: 0x1c05a3f4, first: 1279008237, last: 1279297671, next: 0x1c0168fd },
  { block: 46368, bits: 0x1c387f6f, first: 1263163443, last: 1269211443, next: 0x1d00e1fd },
]

const TargetView: LabView = ({ onResult }) => {
  const fields = (r: (typeof REAL)[number]) => ({ bits: b.hexBits(r.bits), first: String(r.first), last: String(r.last) })
  const [block, setBlock] = useState('32256'), [f, setF] = useState(() => fields(REAL[0]))
  const [out, setOut] = useState<{ old: number; took: number; counted: number; bits: number; real?: number }>()
  const { run, box } = useRun()
  const pick = (v: string) => { setBlock(v); setF(fields(REAL.find((r) => String(r.block) === v)!)); setOut(undefined) }
  const go = () => run(async () => {
    setOut(undefined)
    const bits = Number(f.bits), first = Number(f.first), last = Number(f.last)
    if (!/^0x[0-9a-f]{8}$/i.test(f.bits.trim()) || !b.toTarget(bits) || (bits & 0x00800000)) fail('The bits are 8 hexadecimal digits, such as 0x1d00ffff.')
    if (!Number.isInteger(first) || !Number.isInteger(last)) fail('A time is a whole number of seconds since 1970.')
    const r = b.retarget(bits, first, last), real = REAL.find((x) => x.bits === bits && x.first === first && x.last === last)
    setOut({ old: bits, ...r, real: real?.next })
    const [was, is] = [b.toTarget(bits), b.toTarget(r.bits)]
    onResult({ target: is < was ? 'smaller' : is > was ? 'larger' : 'same' })
  })
  return (
    <div className="stack">
      <Field label="A real adjustment, at block"><Select value={block} onValue={pick} options={REAL.map((r) => ({ value: String(r.block), label: int(r.block) }))} /></Field>
      <div className="row end">
        <Field label="Bits before"><Input mono value={f.bits} onValue={(bits) => setF({ ...f, bits })} /></Field>
        <Field label="Time of the first block"><Input mono value={f.first} onValue={(first) => setF({ ...f, first })} /></Field>
        <Field label="Time of the last block"><Input mono value={f.last} onValue={(last) => setF({ ...f, last })} /></Field>
      </div>
      <Run busy={false} onClick={go}>Calculate the new target</Run>
      {box}
      {out && (
        <>
          <Stats>
            <Stat label="Time taken" value={`${int(out.took)} s`} sub={`planned: ${int(b.TIMESPAN)} s`} />
            <Stat label="New bits" value={b.hexBits(out.bits)} />
            <Stat label="Difficulty" value={b.difficulty(out.bits).toFixed(2)} sub={`before: ${b.difficulty(out.old).toFixed(2)}`} />
          </Stats>
          {out.counted !== out.took && <Note tone="warning">The time counted is {int(out.counted)} s: the factor of 4 limits it.</Note>}
          <KV rows={[['Old target', <code className="learn-wrap">{b.toTarget(out.old).toString(16).padStart(64, '0')}</code>], ['New target', <code className="learn-wrap">{b.toTarget(out.bits).toString(16).padStart(64, '0')}</code>]]} />
          {out.real !== undefined && (out.real === out.bits ? <Badge tone="good">The same bits as the real block {int(Number(block))}</Badge> : <Badge tone="critical">The chain used {b.hexBits(out.real)}</Badge>)}
        </>
      )}
    </div>
  )
}

const CHANGES = [{ value: '0.5', label: 'Half of them leave' }, { value: '0.25', label: 'Three quarters leave' }, { value: '2', label: 'As many again join' }, { value: '10', label: 'Ten times as many' }]

const MinersView: LabView = ({ onResult }) => {
  const [change, setChange] = useState('0.5')
  const [rows, setRows] = useState<b.Period[]>()
  const go = () => {
    const r = b.miners(Number(change), 3, 10)
    setRows(r)
    onResult({ minutes: String(Math.round(r[3].minutes)) })
  }
  const line = (name: string, slot: number, f: (p: b.Period) => number) => ({ name, slot, step: true, points: rows!.map((p): [number, number] => [p.period + 1, f(p)]).concat([[rows!.length + 1, f(rows!.at(-1)!)]]) })
  const axis = { x: (v: number) => String(Math.round(v)), xLabel: 'Period of 2,016 blocks', yMin: 0, height: 150 }
  return (
    <div className="stack">
      <Field label="At the start of period 4"><Select value={change} onValue={(v) => { setChange(v); setRows(undefined) }} options={CHANGES} /></Field>
      <Run busy={false} onClick={go}>Run the model</Run>
      {rows && (
        <>
          <Note>A model, not a chain: the miners change once, and every block takes exactly its average time.</Note>
          <LineChart {...axis} yLabel="Minutes between blocks" series={[line('Minutes', 0, (p) => p.minutes)]} />
          <div className="muted">Mining power and difficulty, compared with the start</div>
          <LineChart {...axis} yLabel="Mining power and difficulty" series={[line('Mining power', 1, (p) => p.power), line('Difficulty', 2, (p) => p.difficulty)]} />
          <Table head={['Period', 'Power', 'Difficulty', 'Minutes a block', 'Days it takes']} rows={rows.map((p) => [p.period + 1, p.power, p.difficulty.toFixed(2), p.minutes.toFixed(1), p.days.toFixed(1)])} />
        </>
      )}
    </div>
  )
}

const RegtestView: LabView = ({ onResult }) => {
  const [rows, setRows] = useState<{ height: number; bits: string; difficulty: number }[]>()
  const { busy, run, box } = useChainRun()
  const go = () => run(async () => {
    setRows(undefined)
    const tip = await ask<number>('getblockcount')
    const read = async (height: number) => ask<{ height: number; bits: string; difficulty: number }>('getblockheader', [await ask<string>('getblockhash', [height])])
    const found = [await read(1), await read(tip)]
    setRows(found)
    onResult({ same: found[0].bits === found[1].bits ? 'yes' : 'no' })
  })
  return (
    <div className="stack">
      <div><Button kind="primary" icon="play" disabled={busy} onClick={go}>Read two block headers</Button></div>
      {box}
      {rows && <Table head={['Block', 'Bits', 'Difficulty']} rows={rows.map((r) => [int(r.height), <span className="mono">0x{r.bits}</span>, r.difficulty.toPrecision(3)])} />}
    </div>
  )
}

export const CALC_VIEWS: Record<string, LabView> = {
  odds: OddsView, target: TargetView, miners: MinersView,
  regtest: (p) => <Chain><RegtestView {...p} /></Chain>,
}
