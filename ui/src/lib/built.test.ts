import { describe, expect, it } from 'vitest'
import type { Contract } from '../types'
import { completed, have, type Built } from './built'

const contract = (name: string, key: string) => ({ name, key, build: key.slice(-1) }) as Contract
const run = (file: string) => ({ files: { 0: file }, edits: {} })

describe('what the core sends of a build', () => {
  const [a, b, vm] = [contract('A', 'a1'), contract('B', 'b1'), contract('vm', 'v1')]
  const had: Built = { contracts: [a, b], builds: { 1: run('src/A.sol') }, cheatcodes: vm }
  it('is asked for with what is here already', () => {
    expect(have(had)).toEqual({ contracts: ['a1', 'b1', 'v1'], builds: ['1'] })
    // A contract of a lab, or of an imported experiment, has no key.
    expect(have({ contracts: [{ name: 'L' } as Contract], builds: {}, cheatcodes: null })).toEqual({ contracts: [], builds: [] })
  })
  it('changes nothing if nothing has changed', () => {
    const now = completed({ contracts: ['a1', 'b1'], builds: { 1: null }, cheatcodes: 'v1' }, had)
    expect([now.contracts === had.contracts, now.builds === had.builds, now.cheatcodes === vm]).toEqual([true, true, true])
  })
  it('keeps what stayed the same, and takes the rest', () => {
    const c = contract('B', 'b2')
    const now = completed({ contracts: ['a1', c], builds: { 1: null, 2: run('src/B.sol') }, cheatcodes: 'v1' }, had)
    expect(now.contracts[0]).toBe(a)
    expect(now.contracts[1]).toBe(c)
    expect(now.builds).toEqual({ 1: had.builds[1], 2: run('src/B.sol') })
    // Gone, or in another order.
    expect(completed({ contracts: ['b1'], builds: { 1: null }, cheatcodes: null }, had)).toEqual({ contracts: [b], builds: had.builds, cheatcodes: null })
    expect(completed({ contracts: ['b1', 'a1'], builds: { 1: null }, cheatcodes: 'v1' }, had).contracts).toEqual([b, a])
  })
  it('is refused if it names what is not here', () => {
    expect(() => completed({ contracts: ['x9'], builds: {}, cheatcodes: null }, had)).toThrow(/not complete/)
  })
})
