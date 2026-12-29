import { describe, expect, it } from 'vitest'
import { compare, defaultSelection, oldStoreKey, otherForge, sharedFunctions, storeKey, type GasContract } from './gas-model'

const c = (contract: string, fns: Record<string, number>, size = 100): GasContract => ({
  contract, deployment: { gas: 1000, size },
  functions: Object.fromEntries(Object.entries(fns).map(([k, v]) => [k, { calls: 1, min: v, mean: v, median: v, max: v }])),
})

describe('gas model', () => {
  it('warns when a baseline was measured by another release of Forge', () => {
    const at = (forge?: string) => ({ at: 0, conditions: {}, data: [], forge })
    expect(otherForge(at('1.10.1-v1.10.1'), at('1.11.0-v1.11.0'))).toContain('measured with Forge 1.10')
    expect(otherForge(at(), at('1.11.0'))).toContain('without the version')
    for (const [a, b] of [[undefined, '1.10.1'], ['1.11.0', '1.11.1'], ['1.11.0', undefined]]) expect(otherForge(at(a), at(b))).toBeUndefined()
  })
  it('sorts deltas by magnitude and ignores unmatched functions', () => {
    const d = compare([c('A', { 'f()': 100, 'g()': 100 })], [c('A', { 'f()': 110, 'g()': 40, 'h()': 1 })], 'mean')
    expect(d.slice(0, 2).map((x) => [x.item, x.delta])).toEqual([['g()', -60], ['f()', 10]])
    expect(d.some((x) => x.item === 'h()')).toBe(false)
  })
  it('picks alternative implementations over incidental getter overlap', () => {
    const data = [c('L', { 'n()': 1, 'set()': 1 }), c('P', { 'n()': 1, 'a()': 1, 'b()': 1 }), c('S1', { 'add()': 2, 't()': 1 }), c('S2', { 'add()': 1, 't()': 1 })]
    expect(defaultSelection(data).sort()).toEqual(['S1', 'S2'])
    expect(sharedFunctions(data.slice(2))).toEqual(['add()', 't()'])
  })
  it('sanitises store keys', () => expect(storeKey('my app.v2')).toBe('gas-my-app-v2'))
  it('tells long paths apart', () => {
    const long = `/home/somebody/${'a-folder/'.repeat(8)}`
    const [a, b] = [storeKey(`${long}one`), storeKey(`${long}two`)]
    expect(a).not.toBe(b)
    expect(oldStoreKey(`${long}one`)).toBe(oldStoreKey(`${long}two`))
    for (const k of [a, b]) expect(k).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
  })
})
