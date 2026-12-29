// What the Networks panel decides without a chain: where a bridge message stands, whether the books
// balance, and a model of how a transaction spreads between peers.
import type { Address, Hex } from 'viem'

export interface BridgeMessage { fromChain: bigint; fromBridge: Address; toChain: bigint; toBridge: Address; nonce: bigint; recipient: Address; amount: bigint }
export type Side = 'A' | 'B'
export interface Seen {
  id: Hex
  from: Side
  message: BridgeMessage
  /** Block of the event that sent it, if that is still part of the source chain. */
  block: number | null
  /** Validator signatures the relayer holds, ordered by signer. */
  signatures: Hex[] | null
  /** How often the destination has accepted it. */
  delivered: number
  /** The destination has its id on record. */
  processed: boolean
}
export type Status = 'delivered' | 'unbacked' | 'signed' | 'waiting' | 'ready' | 'dropped'

/** Blocks built on top of the one holding the event. */
export const confirmations = (m: Seen, head: number) => (m.block === null ? 0 : head - m.block)

export function status(m: Seen, sourceHead: number, required: number): Status {
  if (m.processed || m.delivered) return m.block === null ? 'unbacked' : 'delivered'
  if (m.signatures) return 'signed'
  if (m.block === null) return 'dropped'
  return confirmations(m, sourceHead) < required ? 'waiting' : 'ready'
}

/** What an honest validator does when asked to sign: it looks at the source chain itself. */
export function attest(m: Seen, sourceHead: number, required: number): 'sign' | 'wait' | 'refuse' {
  if (m.block === null) return 'refuse'
  return confirmations(m, sourceHead) < required ? 'wait' : 'sign'
}

/** The oldest message the relayer can move forward, and how. */
export function nextStep(messages: Seen[], heads: Record<Side, number>, required: number) {
  for (const m of messages) {
    const s = status(m, heads[m.from], required)
    if (s === 'signed') return { m, action: 'deliver' as const }
    if (s === 'ready') return { m, action: 'sign' as const }
  }
  return null
}

/**
 * Wrapped tokens, plus burns whose release is still on its way, must not exceed what is locked.
 * The result is how much of them has nothing behind it.
 */
export function unbacked(locked: bigint, supply: bigint, messages: Seen[]): bigint {
  const returning = messages.reduce((t, m) => (m.from === 'B' && m.block !== null && !m.processed ? t + m.message.amount : t), 0n)
  const short = supply + returning - locked
  return short > 0n ? short : 0n
}

// ---- gossip: a model, since Anvil has no peers ----

export interface Link { a: number; b: number; ms: number }
export interface Arrival { node: number; at: number; from: number | null; hops: number }

/** mulberry32: small, seeded, and the same everywhere. */
export function random(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), s | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A connected peer graph: a random tree, then random links up to `peers` per node on average. */
export function network(seed: number, nodes: number, peers: number, minMs: number, maxMs: number): Link[] {
  const rnd = random(seed)
  const int = (n: number) => Math.floor(rnd() * n)
  const links: Link[] = []
  const linked = new Set<string>()
  const add = (a: number, b: number) => {
    const key = `${Math.min(a, b)}-${Math.max(a, b)}`
    if (a === b || linked.has(key)) return
    linked.add(key)
    links.push({ a, b, ms: minMs + int(maxMs - minMs + 1) })
  }
  for (let i = 1; i < nodes; i++) add(i, int(i))
  const wanted = Math.min(Math.round((nodes * peers) / 2), (nodes * (nodes - 1)) / 2)
  while (links.length < wanted) add(int(nodes), int(nodes))
  return links
}

/**
 * Every node passes the transaction to all its peers but the one it came from, the moment it first
 * hears of it. So each hears it first along its fastest path; all other copies are redundant.
 */
export function spread(nodes: number, links: Link[], origin: number): { order: Arrival[]; messages: number } {
  const order: Arrival[] = []
  const best: Arrival[] = [{ node: origin, at: 0, from: null, hops: 0 }]
  const done = new Set<number>()
  while (best.length && done.size < nodes) {
    best.sort((x, y) => x.at - y.at || x.node - y.node)
    const next = best.shift()!
    if (done.has(next.node)) continue
    done.add(next.node)
    order.push(next)
    for (const l of links) {
      const to = l.a === next.node ? l.b : l.b === next.node ? l.a : null
      if (to !== null && !done.has(to)) best.push({ node: to, at: next.at + l.ms, from: next.node, hops: next.hops + 1 })
    }
  }
  // Each node sends once per link, except back to where it heard it first.
  return { order, messages: 2 * links.length - (order.length - 1) }
}
