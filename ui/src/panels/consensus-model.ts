/**
 * A deliberately simplified slot-based proof-of-stake model (not a real protocol): LMD-GHOST fork
 * choice, one checkpoint vote per validator per epoch, justification and finality at 2/3 of stake.
 * Pure and deterministic: the same seed and settings always give the same run.
 */
export const EPOCH = 8
export const VALIDATORS = 32
export const MAX_SLOT = 320

export interface Settings { offline: number; adversarial: number; latency: number; partition: boolean }
export interface Validator { id: number; stake: number; /** Where this validator falls when picking the offline/adversarial/partitioned sets. */ rank: number }
export type Role = 'honest' | 'offline' | 'adversarial'

export interface Block { id: number; slot: number; parent: number; proposer: number; visibleAt: number[] }
export interface Checkpoint { epoch: number; block: number }
export interface Attestation { validator: number; slot: number; head: number; source?: Checkpoint; target?: Checkpoint; visibleAt: number[] }

export interface State {
  seed: number
  slot: number
  validators: Validator[]
  blocks: Block[]
  attestations: Attestation[]
  justified: Checkpoint[]
  finalized: Checkpoint[]
  /** Settings in force during the latest slot. */
  settings: Settings
}

/** Scripted conditions on top of the sliders. */
export interface Scenario { id: string; label: string; hint: string; settings: Settings; partition?: [number, number] }
const calm: Settings = { offline: 0, adversarial: 0, latency: 0, partition: false }
export const SCENARIOS: Scenario[] = [
  { id: 'healthy', label: 'Healthy', hint: 'Every message arrives in its slot: each epoch is justified, then finalised.', settings: calm },
  { id: 'offline', label: '40% offline', hint: 'Blocks continue, but 60% of stake can never reach two thirds: no finality.', settings: { ...calm, offline: 40 } },
  { id: 'partition', label: 'Partition, then heal', hint: 'Slots 17 to 40 split the network in half. Both sides build; finality stops until it heals.', settings: calm, partition: [17, 40] },
  { id: 'latency', label: 'Latency forks', hint: 'Messages take up to 3 slots, so proposers miss recent blocks and fork the chain.', settings: { ...calm, latency: 3 } },
  { id: 'adversarial', label: '30% adversarial', hint: 'Adversaries propose on an older block and vote for their own branch. They stay a minority.', settings: { ...calm, adversarial: 30 } },
]

/** Uniform in [0, 1), a pure function of its inputs. */
function random(...key: number[]): number {
  let h = 0x811c9dc5
  for (const k of key) {
    h = Math.imul(h ^ k, 0x01000193)
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
    h ^= h >>> 13
  }
  h = Math.imul(h ^ (h >>> 16), 0x297a2d39)
  return ((h ^ (h >>> 15)) >>> 0) / 2 ** 32
}
const order = <T,>(items: T[], key: (t: T) => number) => [...items].sort((a, b) => key(a) - key(b))

export function init(seed: number): State {
  const ids = Array.from({ length: VALIDATORS }, (_, i) => i)
  const ranked = order(ids, (i) => random(seed, 1, i))
  const validators = ids.map((id) => ({ id, stake: [24, 32, 40][Math.floor(random(seed, 2, id) * 3)], rank: ranked.indexOf(id) }))
  const genesis: Checkpoint = { epoch: 0, block: 0 }
  return { seed, slot: 0, validators, blocks: [{ id: 0, slot: 0, parent: -1, proposer: -1, visibleAt: Array(VALIDATORS).fill(0) }], attestations: [], justified: [genesis], finalized: [genesis], settings: calm }
}

export const totalStake = (s: State) => s.validators.reduce((n, v) => n + v.stake, 0)

/** Takes validators in rank order until they hold at least `percent` of the stake. */
function share(s: State, percent: number, fromTop: boolean): Set<number> {
  const limit = (totalStake(s) * percent) / 100
  const out = new Set<number>()
  let sum = 0
  for (const v of order(s.validators, (v) => (fromTop ? -v.rank : v.rank))) {
    // Round up past the threshold, so "40% offline" leaves at most 60% online.
    if (sum >= limit) break
    out.add(v.id)
    sum += v.stake
  }
  return out
}
export function roles(s: State, settings = s.settings): Role[] {
  const offline = share(s, settings.offline, false)
  const bad = share(s, settings.adversarial, true)
  return s.validators.map((v) => (offline.has(v.id) ? 'offline' : bad.has(v.id) ? 'adversarial' : 'honest'))
}
/** Which side of a partition each validator is on: alternate ranks, so both hold about half. */
export const side = (v: Validator) => v.rank % 2

export function ancestors(blocks: Block[], id: number): Set<number> {
  const out = new Set<number>()
  for (let b = id; b >= 0; b = blocks[b].parent) out.add(b)
  return out
}
const latestUpTo = (blocks: Block[], head: number, slot: number) => {
  let b = head
  while (blocks[b].slot > slot) b = blocks[b].parent
  return b
}

/** Stake supporting each block: every validator's latest head vote counts for that block and its ancestors. */
export function weights(s: State, seen: (a: Attestation) => boolean = () => true): number[] {
  const latest = new Map<number, Attestation>()
  for (const a of s.attestations) if (seen(a)) latest.set(a.validator, a)
  const w: number[] = Array(s.blocks.length).fill(0)
  for (const a of latest.values()) w[a.head] += s.validators[a.validator].stake
  // Children always have higher ids than parents.
  for (let i = s.blocks.length - 1; i > 0; i--) w[s.blocks[i].parent] += w[i]
  return w
}

/** LMD-GHOST from the newest justified checkpoint: always follow the heaviest child. `viewer` -1 sees everything. */
export function headOf(s: State, viewer = -1): number {
  const visible = (x: { visibleAt: number[] }) => viewer < 0 || x.visibleAt[viewer] <= s.slot
  const known = new Set([0])
  const children: number[][] = s.blocks.map(() => [])
  for (const b of s.blocks.slice(1)) {
    if (!visible(b) || !known.has(b.parent)) continue
    known.add(b.id)
    children[b.parent].push(b.id)
  }
  const w = weights(s, visible)
  let head = [...s.justified].reverse().find((c) => known.has(c.block))?.block ?? 0
  while (children[head].length) head = children[head].reduce((a, b) => (w[b] > w[a] || (w[b] === w[a] && b > a) ? b : a))
  return head
}

export const sameCheckpoint = (a?: Checkpoint, b?: Checkpoint) => a?.epoch === b?.epoch && a?.block === b?.block

/** Stake behind each checkpoint vote (source → target) cast for `epoch`. */
export function tally(s: State, epoch: number) {
  const links = new Map<string, { source: Checkpoint; target: Checkpoint; stake: number }>()
  for (const a of s.attestations) {
    if (!a.target || a.target.epoch !== epoch) continue
    const key = `${a.source!.epoch}:${a.source!.block}>${a.target.block}`
    const l = links.get(key) ?? { source: a.source!, target: a.target, stake: 0 }
    l.stake += s.validators[a.validator].stake
    links.set(key, l)
  }
  return [...links.values()]
}

/** Share of all stake behind the most popular checkpoint of each completed epoch. */
export function participation(s: State): [number, number][] {
  const total = totalStake(s)
  const completed = Math.floor((s.slot + 1) / EPOCH) - 1
  return Array.from({ length: Math.max(0, completed) }, (_, i) => [i + 1, (Math.max(0, ...tally(s, i + 1).map((l) => l.stake)) / total) * 100])
}

export function step(prev: State, settings: Settings): State {
  if (prev.slot >= MAX_SLOT) return prev
  const slot = prev.slot + 1
  const s: State = { ...prev, slot, settings, blocks: [...prev.blocks], attestations: [...prev.attestations], justified: [...prev.justified], finalized: [...prev.finalized] }
  const role = roles(s, settings)
  const epoch = Math.floor(slot / EPOCH)

  if (!settings.partition && prev.settings.partition) {
    // The partition healed: everything that was held back arrives now.
    const release = <T extends { visibleAt: number[] }>(x: T): T => (x.visibleAt.includes(Infinity) ? { ...x, visibleAt: x.visibleAt.map((t) => (t === Infinity ? slot : t)) } : x)
    s.blocks = s.blocks.map(release)
    s.attestations = s.attestations.map(release)
  }
  const deliver = (from: number, kind: number) =>
    s.validators.map((to) => {
      if (to.id === from) return slot
      if (settings.partition && side(to) !== side(s.validators[from])) return Infinity
      return slot + Math.floor(random(s.seed, 3, slot, kind, from, to.id) * (settings.latency + 1))
    })

  // Proposer: stake-weighted lottery.
  let ticket = random(s.seed, 4, slot) * totalStake(s)
  const proposer = s.validators.find((v) => (ticket -= v.stake) < 0)!.id
  if (role[proposer] !== 'offline') {
    let parent = headOf(s, proposer)
    // An adversary tries to replace the latest block by building beside it.
    if (role[proposer] === 'adversarial' && s.blocks[parent].parent >= 0) parent = s.blocks[parent].parent
    s.blocks.push({ id: s.blocks.length, slot, parent, proposer, visibleAt: deliver(proposer, 0) })
  }

  // This slot's committee: each validator attests once per epoch.
  const committee = order(s.validators, (v) => random(s.seed, 5, epoch, v.id)).slice((slot % EPOCH) * (VALIDATORS / EPOCH), (slot % EPOCH + 1) * (VALIDATORS / EPOCH))
  const adversarialTip = [...s.blocks].reverse().find((b) => role[b.proposer] === 'adversarial' && slot - b.slot < EPOCH)?.id
  const cast: Attestation[] = []
  for (const v of committee) {
    if (role[v.id] === 'offline') continue
    const a: Attestation = { validator: v.id, slot, head: headOf(s, v.id), visibleAt: deliver(v.id, 1) }
    if (role[v.id] === 'adversarial') {
      // Supports its own branch and withholds the checkpoint vote.
      a.head = adversarialTip ?? a.head
    } else if (epoch > 0) {
      const chain = ancestors(s.blocks, a.head)
      a.source = [...s.justified].reverse().find((c) => c.epoch < epoch && chain.has(c.block)) ?? s.justified[0]
      a.target = { epoch, block: latestUpTo(s.blocks, a.head, epoch * EPOCH) }
    }
    cast.push(a)
  }
  s.attestations.push(...cast)

  if (epoch > 0) {
    const quorum = (totalStake(s) * 2) / 3
    for (const link of tally(s, epoch)) {
      if (link.stake < quorum) continue
      if (!s.justified.some((c) => sameCheckpoint(c, link.target))) s.justified.push(link.target)
      if (link.target.epoch === link.source.epoch + 1 && !s.finalized.some((c) => sameCheckpoint(c, link.source))) s.finalized.push(link.source)
    }
  }
  return s
}

export const partitionedAt = (scenario: Scenario, slot: number) => !!scenario.partition && slot >= scenario.partition[0] && slot <= scenario.partition[1]

/** Runs `n` slots of a scenario with the given slider values. */
export function run(state: State, scenario: Scenario, settings: Settings, n: number): State {
  let s = state
  for (let i = 0; i < n; i++) s = step(s, { ...settings, partition: settings.partition || partitionedAt(scenario, s.slot + 1) })
  return s
}

export type Status = 'finalized' | 'justified' | 'head-chain' | 'orphaned'
export function statuses(s: State): Status[] {
  const chain = ancestors(s.blocks, headOf(s))
  const under = (cs: Checkpoint[]) => ancestors(s.blocks, cs.reduce((a, b) => (b.epoch >= a.epoch ? b : a)).block)
  const final = under(s.finalized)
  const just = under(s.justified)
  return s.blocks.map((b) => (final.has(b.id) ? 'finalized' : !chain.has(b.id) ? 'orphaned' : just.has(b.id) ? 'justified' : 'head-chain'))
}
