import { useMemo, useState } from 'react'
import { Graph, type GEdge, type GNode } from '../components/Graph'
import { Field, Input, Note, Slider, Stat, Stats } from '../components/ui'
import { network, random, spread } from './net-model'

/** Integer inside its range, whatever was typed. */
const clamp = (text: string, min: number, max: number) => Math.min(max, Math.max(min, Math.floor(Number(text)) || min))

export function Gossip() {
  const [seedText, setSeed] = useState('1')
  const [nodesText, setNodes] = useState('14')
  const [peersText, setPeers] = useState('3')
  const [minText, setMin] = useState('20')
  const [maxText, setMax] = useState('120')
  const [originText, setOrigin] = useState('0')
  const [time, setTime] = useState<number | null>(null)

  const seed = clamp(seedText, 0, 1e9), nodes = clamp(nodesText, 4, 30), peers = clamp(peersText, 2, 6)
  const minMs = clamp(minText, 1, 1000), maxMs = clamp(maxText, minMs, 2000)
  const origin = clamp(originText, 0, nodes - 1)
  const links = useMemo(() => network(seed, nodes, peers, minMs, maxMs), [seed, nodes, peers, minMs, maxMs])
  const { order, messages } = useMemo(() => spread(nodes, links, origin), [nodes, links, origin])
  // The block producer is picked by the seed alone, so that moving the sender shows what it changes.
  const producer = Math.floor(random(seed ^ 0x5eed)() * nodes)
  const end = order[order.length - 1].at
  const now = Math.min(time ?? end, end)
  const arrival = new Map(order.map((a) => [a.node, a]))
  const name = (n: number) => `Node ${n}`

  const gnodes: GNode[] = order.map(({ node, at }) => ({
    id: String(node), title: name(node), width: 128,
    kind: node === origin ? 'Sender’s node' : node === producer ? 'Block producer' : 'Peer',
    lines: [at <= now ? `heard at ${at} ms` : 'not yet'],
    tone: at > now ? 'muted' : node === origin ? 'accent' : node === producer ? 'yellow' : 'good',
  }))
  // Drawn from the earlier hearer to the later one; the fastest paths stand out.
  const gedges: GEdge[] = links.map((l) => {
    const [from, to] = arrival.get(l.a)!.at <= arrival.get(l.b)!.at ? [l.a, l.b] : [l.b, l.a]
    const first = arrival.get(to)!.from === from
    return { from: String(from), to: String(to), label: first ? `${l.ms} ms` : undefined, dashed: !first, active: first && arrival.get(to)!.at <= now }
  })
  const half = order[Math.ceil(nodes / 2) - 1].at

  return (
    <div className="pad">
      <Note>This is a model, not a measurement. Anvil has no peers, so nothing here touches a chain: each node forwards a new transaction to all its peers at once, and every link takes a fixed time. Real clients also announce hashes first, limit whom they send to and have changing delays.</Note>
      <div className="net-form">
        <Field label="Seed" hint="Same seed, same network"><Input type="number" value={seedText} onValue={setSeed} /></Field>
        <Field label="Nodes (4–30)"><Input type="number" min={4} max={30} value={nodesText} onValue={setNodes} /></Field>
        <Field label="Peers per node (2–6)"><Input type="number" min={2} max={6} value={peersText} onValue={setPeers} /></Field>
        <Field label="Fastest link (ms)"><Input type="number" min={1} value={minText} onValue={setMin} /></Field>
        <Field label="Slowest link (ms)"><Input type="number" min={1} value={maxText} onValue={setMax} /></Field>
        <Field label="Sent from node"><Input type="number" min={0} max={nodes - 1} value={originText} onValue={setOrigin} /></Field>
      </div>
      <Stats>
        <Stat label="Half the network" value={`${half} ms`} />
        <Stat label="Everyone" value={`${end} ms`} />
        <Stat label="Block producer" value={`${arrival.get(producer)!.at} ms`} sub={name(producer)} />
        <Stat label="Copies sent" value={messages} sub={`${messages - (nodes - 1)} of them redundant`} />
      </Stats>
      <Field label={`Time since sending: ${now} ms, ${order.filter((a) => a.at <= now).length} of ${nodes} nodes have it`}>
        <Slider aria-label="Time since sending" min={0} max={end} value={now} onValue={setTime} />
      </Field>
      <div className="net-gossip-graph"><Graph nodes={gnodes} edges={gedges} /></div>
      <table className="table">
        <thead><tr><th>Heard</th><th>From</th><th className="num">After</th><th className="num">Hops</th></tr></thead>
        <tbody>
          {order.map((a) => (
            <tr key={a.node} className={a.at > now ? 'muted' : undefined}>
              <td>{name(a.node)}{a.node === producer && ' (block producer)'}</td>
              <td>{a.from === null ? 'the sender' : name(a.from)}</td>
              <td className="num">{a.at} ms</td>
              <td className="num">{a.hops}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
