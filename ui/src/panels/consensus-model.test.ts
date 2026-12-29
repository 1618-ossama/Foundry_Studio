import { describe, expect, it } from 'vitest'
import { ancestors, EPOCH, headOf, init, participation, run, SCENARIOS, statuses, type State } from './consensus-model'

const play = (id: string, slots: number, seed = 1, from?: State) => {
  const sc = SCENARIOS.find((s) => s.id === id)!
  return run(from ?? init(seed), sc, sc.settings, slots)
}
const lastFinal = (s: State) => Math.max(...s.finalized.map((c) => c.epoch))
const forks = (s: State) => statuses(s).filter((x) => x === 'orphaned').length
const SEEDS = [1, 2, 3, 7, 42, 99]

describe('consensus model', () => {
  it('is deterministic for a seed', () => {
    expect(play('latency', 60, 5)).toEqual(play('latency', 60, 5))
    expect(play('latency', 60, 5).blocks).not.toEqual(play('latency', 60, 6).blocks)
  })

  it.each(SEEDS)('finalises every epoch when healthy (seed %i)', (seed) => {
    const s = play('healthy', 8 * EPOCH, seed)
    expect(lastFinal(s)).toBeGreaterThanOrEqual(6)
    expect(forks(s)).toBe(0)
    expect(participation(s)[2][1]).toBe(100)
  })

  it.each(SEEDS)('never finalises with 40%% offline (seed %i)', (seed) => {
    const s = play('offline', 10 * EPOCH, seed)
    expect(s.justified).toHaveLength(1)
    expect(lastFinal(s)).toBe(0)
    expect(s.blocks.length).toBeGreaterThan(20)
  })

  it.each(SEEDS)('forks and stalls during a partition, then recovers (seed %i)', (seed) => {
    const split = play('partition', 40, seed)
    expect(lastFinal(split)).toBeLessThanOrEqual(1)
    expect(forks(split)).toBeGreaterThan(3)
    const healed = play('partition', 40, seed, split)
    expect(lastFinal(healed)).toBeGreaterThanOrEqual(7)
  })

  it('forks under latency', () => {
    for (const seed of SEEDS) expect(forks(play('latency', 64, seed))).toBeGreaterThan(0)
  })

  it('never abandons a finalised block', () => {
    for (const id of SCENARIOS.map((s) => s.id))
      for (const seed of SEEDS) {
        let s = init(seed)
        const final = new Set<number>()
        for (let i = 0; i < 96; i++) {
          s = play(id, 1, seed, s)
          s.finalized.forEach((c) => final.add(c.block))
          const chain = ancestors(s.blocks, headOf(s))
          expect([...final].filter((b) => !chain.has(b)), `${id} seed ${seed} slot ${s.slot}`).toEqual([])
        }
      }
  })
})
