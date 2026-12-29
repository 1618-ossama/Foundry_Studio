import { useEffect, useState } from 'react'
import { parseUnits } from 'viem'
import { Graph, type GEdge, type GNode } from '../components/Graph'
import { Badge, Button, Check, Empty, ErrorBox, Field, Input, Note, Section, Select, Spacer, Tabs, Toolbar, type Tone } from '../components/ui'
import { errText, int, short, wad } from '../lib/format'
import { guard, openPanel, useStore } from '../store'
import { addChain, alter, deploy, describe, invent, loadChains, mine, refresh, reorg, replay, setAuto, setChecks, setConfirmations, step, stopChain, transfer, useNet, type SideData } from './net-bridge'
import { confirmations, status, unbacked, type Seen, type Side, type Status } from './net-model'
import { Gossip } from './net-gossip'
import './Networks.css'

const SIDES = ['A', 'B'] as const

function Canvas() {
  const { chains, heads, sides, data, messages, confirmations: need } = useNet()
  const node = useStore((s) => s.node)
  const head = useStore((s) => s.head)
  const bridged = sides ? [sides.A.chain, sides.B.chain] : []
  const flying = (from: Side) => (data ? messages.filter((m) => m.from === from && ['waiting', 'ready', 'signed'].includes(status(m, data[from].head, need))).length : 0)
  const nodes: GNode[] = chains.map((c) => {
    const side = SIDES.find((s) => sides?.[s].chain === c.id)
    const d = side && data?.[side]
    return {
      id: String(c.id), title: c.name, kind: side ? (side === 'A' ? 'Chain · asset’s home' : 'Chain · wrapped copy') : 'Chain', tone: side === 'A' ? 'blue' : side === 'B' ? 'aqua' : undefined,
      lines: [`chain id ${c.chainId} · ${c.url ? `block ${heads[c.id] ?? '…'}` : 'starting…'}`, ...(d ? [side === 'A' ? `${wad(d.total)} COIN locked` : `${wad(d.total)} wCOIN issued`] : [])],
    }
  })
  if (node.running) nodes.push({ id: 'main', title: 'Main node', kind: 'Not part of the bridge', tone: 'muted', lines: [`block ${head ? int(head.number) : '…'}`] })
  const edges: GEdge[] = []
  if (sides) {
    nodes.push({ id: 'relayer', title: 'Relayer', kind: 'Off chain', tone: 'accent', lines: [`${flying('A')} in flight A to B`, `${flying('B')} in flight B to A`] })
    const [a, b] = bridged.map(String)
    edges.push({ from: a, to: 'relayer', label: flying('A') ? 'message' : undefined, active: flying('A') > 0, tone: 'blue' })
    edges.push({ from: 'relayer', to: b, label: flying('B') ? 'message back' : undefined, active: flying('B') > 0, tone: 'aqua' })
  }
  return <div className="net-canvas" data-testid="canvas"><Graph nodes={nodes} edges={edges} /></div>
}

function Chains() {
  const { chains, heads, sides, busy } = useNet()
  const [chainId, setChainId] = useState('')
  const valid = !chainId || /^[1-9]\d{0,14}$/.test(chainId)
  return (
    <Section title="Chains">
      {chains.length > 0 && (
        <table className="table net-chains">
          <thead><tr><th>Name</th><th className="num">Chain id</th><th className="num">Block</th><th>RPC</th><th /></tr></thead>
          <tbody>
            {chains.map((c) => (
              <tr key={c.id}>
                <td>{c.name}</td>
                <td className="num">{c.chainId}</td>
                <td className="num">{heads[c.id] ?? '—'}</td>
                <td className="mono">{c.url?.replace('http://', '') ?? 'starting…'}</td>
                <td className="right nowrap">
                  <Button small icon="plus" aria-label={`Mine a block on ${c.name}`} disabled={!c.url || !!busy} onClick={() => mine(c.id)}>Mine</Button>{' '}
                  <Button small icon="stop" aria-label={`Stop ${c.name}`} onClick={() => stopChain(c.id)}>Stop</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row end">
        <div className="net-narrow"><Field label="New chain id" error={valid ? undefined : 'A whole number above zero'}><Input value={chainId} onValue={setChainId} placeholder="next free" /></Field></div>
        <Button icon="plus" disabled={!valid} onClick={async () => { await addChain(chainId ? Number(chainId) : undefined); setChainId('') }}>Add chain</Button>
        {chains.length > 1 && <Button kind="ghost" icon="stop" onClick={() => stopChain()}>Stop all</Button>}
        <span className="muted">These run beside the main node{sides ? '' : ', which the bridge leaves alone'}. They end with the app.</span>
      </div>
    </Section>
  )
}

function SideView({ side, d }: { side: Side; d: SideData }) {
  const { sides, busy } = useNet()
  const [amount, setAmount] = useState(side === 'A' ? '100' : '40')
  const [depth, setDepth] = useState('1')
  let wei = 0n
  try {
    wei = parseUnits(amount, 18)
  } catch {
    /* shown as invalid below */
  }
  const steps = Number(depth)
  const max = d.head - sides![side].deployedAt
  const coin = side === 'A' ? 'COIN' : 'wCOIN'
  return (
    <div className="stack net-side" data-testid={`side-${side}`}>
      <h3>Chain {side}: block <span data-testid={`head-${side}`}>{d.head}</span></h3>
      <dl className="net-balances">
        <dt>Alice holds</dt><dd data-testid={`alice-${side}`}>{wad(d.alice)} {coin}</dd>
        <dt>{side === 'A' ? 'Locked in the vault' : 'wCOIN in existence'}</dt><dd data-testid={`total-${side}`}>{wad(d.total)} {coin}</dd>
      </dl>
      <div className="row end">
        <div className="net-narrow"><Field label={`Amount (${coin})`} error={wei <= 0n ? 'Above zero' : d.alice > 0n && wei > d.alice ? 'More than Alice holds' : undefined} hint={d.alice === 0n ? 'Alice has none here yet' : undefined}><Input value={amount} onValue={setAmount} inputMode="decimal" /></Field></div>
        <Button kind={side === 'A' ? 'primary' : undefined} disabled={!!busy || wei <= 0n || wei > d.alice} onClick={() => transfer(side, wei)}>{side === 'A' ? 'Lock on A' : 'Burn on B'}</Button>
      </div>
      <div className="row end">
        <div className="net-narrow"><Field label="Blocks to drop"><Input type="number" min={1} value={depth} onValue={setDepth} /></Field></div>
        <Button kind="danger" disabled={!!busy || !Number.isInteger(steps) || steps < 1 || steps > max} onClick={() => reorg(side, steps)}>Reorg chain {side}</Button>
      </div>
      <table className="table net-blocks">
        <thead><tr><th className="num">Block</th><th>Hash</th><th className="num">Transactions</th></tr></thead>
        <tbody>
          {d.blocks.map((b) => <tr key={b.number}><td className="num">{b.number}</td><td className="mono">{short(b.hash, 6)}</td><td className="num">{b.txs}</td></tr>)}
        </tbody>
      </table>
    </div>
  )
}

const STATUS: Record<Status, [Tone, string]> = {
  waiting: ['info', 'Waiting for confirmations'],
  ready: ['info', 'Ready to be signed'],
  signed: ['info', 'Signed, not delivered'],
  delivered: ['good', 'Delivered'],
  unbacked: ['critical', 'Paid out, not on the source chain'],
  dropped: ['warning', 'Reorged away, never signed'],
}

function Message({ m }: { m: Seen }) {
  const { data, confirmations: need, busy } = useNet()
  const head = data![m.from].head
  const s = status(m, head, need)
  return (
    <tr data-testid="message">
      <td>{m.from === 'A' ? 'A to B' : 'B to A'}</td>
      <td>{describe(m.from, m.message)}</td>
      <td>
        <Badge tone={STATUS[s][0]}>{STATUS[s][1]}</Badge>
        {s === 'waiting' && <div className="muted">{confirmations(m, head)} of {need} blocks on top</div>}
        {s === 'signed' && m.block === null && <div className="muted">Its source block is gone; the signatures are not.</div>}
        {m.delivered > 1 && <div className="bad">Paid out {m.delivered} times</div>}
      </td>
      <td className="right">
        <div className="row net-actions">
          {(m.delivered > 0 || m.processed) && <Button small disabled={!!busy} onClick={() => replay(m)}>Deliver again</Button>}
          {m.signatures && <Button small disabled={!!busy} onClick={() => alter(m)}>Alter amount</Button>}
        </div>
      </td>
    </tr>
  )
}

function Bridge() {
  const { data, messages, checks, confirmations: need, auto, busy, log } = useNet()
  // While automated, the relayer makes one move at a time.
  useEffect(() => {
    if (!auto) return
    const t = setInterval(() => void (useNet.getState().busy || guard(step).then((r) => r === undefined && !useNet.getState().busy && setAuto(false))), 1200)
    return () => clearInterval(t)
  }, [auto])
  if (!data) return <p className="muted">Reading both chains…</p>
  const loose = unbacked(data.A.total, data.B.total, messages)
  return (
    <>
      <div data-testid="backing">
        {loose > 0n ? <ErrorBox error={`${wad(loose)} wCOIN have nothing behind them: the two chains no longer add up. Deploy the bridge again for a clean start.`} />
          : <div className="row"><Badge tone="good">Backed</Badge><span className="muted">Every wCOIN has a COIN locked for it.</span></div>}
      </div>
      <div className="cols">{SIDES.map((s) => <SideView key={s} side={s} d={data[s]} />)}</div>

      <Section title="Relayer and validators">
        <p className="muted">A contract cannot read another chain. Three validators look at the source chain and sign what they find there; the relayer only carries messages and signatures, and needs no trust. Two signatures are required.</p>
        <div className="row end">
          <Button disabled={!!busy} onClick={async () => { if ((await step()) === false) throw new Error('Nothing can move: lock or burn something, or mine blocks until it has enough confirmations.') }}>Relayer step</Button>
          <Check checked={auto} onValue={setAuto}>Automate</Check>
          <div className="net-narrow net-wide"><Field label="Blocks validators wait for"><Select value={String(need)} onValue={(v) => setConfirmations(Number(v))} options={['0', '1', '2', '3', '6']} /></Field></div>
          <Button disabled={!!busy} onClick={invent}>Invent a lock</Button>
        </div>
        <fieldset className="net-checks" disabled={!!busy}>
          <legend>Checks on the destination contracts</legend>
          <Check checked={checks.replay} onValue={(replay) => guard(() => setChecks({ ...checks, replay }))}>Refuse a message a second time</Check>
          <Check checked={checks.signatures} onValue={(signatures) => guard(() => setChecks({ ...checks, signatures }))}>Require two validator signatures</Check>
          <span className="muted">Switch one off to see what it prevents. A real bridge has no such switch.</span>
        </fieldset>
        <p className="muted">A reorg is the one thing no contract can check: chain B cannot see that a block on A was replaced. The defence is the wait above. It only covers reorgs shallower than it; on a real chain, wait for finality.</p>
      </Section>

      <Section title="Messages">
        {messages.length === 0 ? <p className="muted">None yet. Lock COIN on chain A to send the first one.</p> : (
          <div className="net-scroll">
            <table className="table">
              <thead><tr><th>Way</th><th>Message</th><th>State</th><th /></tr></thead>
              <tbody>{[...messages].reverse().map((m) => <Message key={m.id} m={m} />)}</tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="What happened">
        {log.length === 0 ? <p className="muted">Deliveries, refusals and reorgs show up here.</p> : (
          <ul className="net-log" data-testid="log">
            {log.map((e) => (
              <li key={e.at}><Badge tone={e.ok ? 'neutral' : 'good'}>{e.ok ? 'Happened' : 'Blocked'}</Badge><div><strong>{e.title}</strong><div className="muted">{e.detail}</div></div></li>
            ))}
          </ul>
        )}
      </Section>
    </>
  )
}

function Simulation() {
  const { chains, sides, busy, lost } = useNet()
  const [failed, setFailed] = useState<string | null>(null)
  // Extra chains have no head events: read them while the panel is open, so outside changes show too.
  useEffect(() => {
    let live = true, t: ReturnType<typeof setTimeout>
    const tick = async () => {
      try {
        await loadChains()
        if (!useNet.getState().busy) await refresh()
        if (live) setFailed(null)
      } catch (e) {
        if (live) setFailed(errText(e))
      }
      if (live) t = setTimeout(tick, 1500)
    }
    void tick()
    return () => { live = false; clearTimeout(t) }
  }, [])
  const start = async () => {
    setFailed(null)
    try {
      await deploy()
    } catch (e) {
      setFailed(errText(e))
    }
  }
  const button = <Button kind={sides ? 'ghost' : 'primary'} small={!!sides} icon={sides ? 'refresh' : 'play'} disabled={!!busy} onClick={start}>{sides ? 'Redeploy bridge' : 'Set up bridge'}</Button>

  if (!chains.length && !sides)
    return (
      <Empty icon="node" title={busy ? `${busy}…` : lost ? 'The bridge is gone' : 'No extra chains are running'}>
        {failed && <ErrorBox error={failed} />}
        <p>{lost ?? 'The bridge needs two chains. Setting it up starts two more Anvil nodes beside the main one, deploys a token and a bridge on them and gives Alice 1,000 COIN. Every action after that is a real transaction.'}</p>
        {button}
        <Button kind="ghost" icon="plus" onClick={() => addChain()}>Just add a chain</Button>
      </Empty>
    )
  return (
    <div className="pad">
      {failed && <ErrorBox error={failed} />}
      {lost && <Note tone="warning">{lost}</Note>}
      <Canvas />
      {!sides && <div className="row">{button}<span className="muted">Uses “Chain A” and “Chain B”, starting whichever is missing.</span></div>}
      {sides && <Bridge />}
      <Chains />
      {sides && <div className="row">{button}<Button kind="ghost" small onClick={() => openPanel('node')}>Control the main node</Button></div>}
    </div>
  )
}

export default function Networks() {
  const [tab, setTab] = useState<'bridge' | 'gossip'>('bridge')
  const busy = useNet((s) => s.busy)
  return (
    <div className="fill">
      <Toolbar>
        <Tabs<'bridge' | 'gossip'> value={tab} onValue={setTab} tabs={[{ id: 'bridge', label: 'Chains and bridge' }, { id: 'gossip', label: 'Gossip model' }]} />
        <Spacer />
        <span aria-live="polite">{busy && <Badge tone="info">{busy}…</Badge>}</span>
      </Toolbar>
      <div className="grow">
        {/* Kept mounted so the automated relayer goes on while the model is shown. */}
        <div className="net-tab" hidden={tab !== 'bridge'}><Simulation /></div>
        {tab === 'gossip' && <Gossip />}
      </div>
    </div>
  )
}
