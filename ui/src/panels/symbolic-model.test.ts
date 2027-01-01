import { expect, it } from 'vitest'
import type { Contract } from '../types'
import { candidates, filterFor, isDynamic, readProperties } from './symbolic-model'

const entry = (symbolic: object | undefined, more = {}) => ({ status: 'Failure', reason: 'r', counterexample: null, kind: { Symbolic: {} }, symbolic, ...more })

it('tells the outcomes apart, worst first', () => {
  const found = readProperties({ 'test/A.t.sol:A': { test_results: {
    'check_Ok(uint256)': entry({ status: 'pass', bounds: { max_paths: 9 }, solver: { stats: { paths: 3 } } }, { status: 'Success', reason: null }),
    'check_Slow(uint256)': entry({ status: 'incomplete', incomplete: { kind: 'timeout', reason: 'solver returned unknown' } }),
    'check_Loop(uint256)': entry({ status: 'incomplete', incomplete: { kind: 'stuck', reason: 'symbolic depth limit exceeded (10000)' } }),
    'check_Bad(uint256)': entry({ status: 'fail_counterexample', replay: { status: 'confirmed' } }),
    'check_Odd(uint256)': entry(undefined),
  } } })
  // Forge 1.10.1 and 1.11.0 say this of a property that never gets to an assertion.
  const [never] = readProperties({ 'test/A.t.sol:A': { test_results: { 'check_Never(uint256)': { status: 'Failure', kind: { Unit: { gas: 0 } }, symbolic: { status: 'incomplete', incomplete: { kind: 'revert_all', reason: 'all symbolic paths reverted' } } } } } })
  expect([never.outcome, never.advice]).toEqual(['undecided', expect.stringMatching(/^Every path reverted before an assertion/)])
  expect(found.map((p) => [p.test.fn, p.outcome])).toEqual([['check_Bad', 'broken'], ['check_Odd', 'failed'], ['check_Slow', 'undecided'], ['check_Loop', 'undecided'], ['check_Ok', 'proved']])
  expect(found[0].confirmed).toBe(true)
  expect([found[2].advice, found[3].advice]).toEqual([expect.stringMatching(/out of time/), expect.stringMatching(/iterations/)])
  expect([found[4].paths, found[4].bounds?.paths]).toEqual([3, 9])
})

it('finds properties and selects exactly one', () => {
  const fn = (name: string, ...types: string[]) => ({ type: 'function', name, inputs: types.map((type) => ({ type })), outputs: [], stateMutability: 'view' })
  const all = candidates([
    { name: 'A', source: 'test/A.t.sol', test: true, abi: [fn('check_X', 'uint256', 'bytes'), fn('test_Y'), fn('proveZ')] },
    { name: 'B', source: 'src/B.sol', test: false, abi: [fn('checkpoint')] },
  ] as unknown as Contract[])
  expect(all.map((c) => c.fn)).toEqual(['check_X', 'proveZ'])
  const { matchTest } = filterFor(all[0])
  expect(new RegExp(matchTest).test('check_X(uint256,bytes)')).toBe(true)
  expect(new RegExp(matchTest).test('check_X(uint256)')).toBe(false)
  expect([isDynamic('a(bytes)'), isDynamic('a(uint256[])'), isDynamic('a(bytes32,uint256[2])')]).toEqual([true, true, false])
})
