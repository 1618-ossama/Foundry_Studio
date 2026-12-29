import { describe, expect, it } from 'vitest'
import { entryCalls, entryTest, filters, readProgress, replayFile, targets, title, type Entry, type Target } from './tests-campaigns-model'

const fn = (name: string, ...types: string[]) => ({ type: 'function', name, inputs: types.map((type) => ({ type, name: '' })), outputs: [], stateMutability: 'nonpayable' })
const contract = (name: string, abi: unknown[], extra = {}) => ({ name, source: `test/${name}.t.sol`, test: true, bytecode: '0x6001', abi, ...extra }) as never

describe('targets', () => {
  it('finds fuzz tests and invariant contracts, not unit tests, abstract contracts or the replay file', () => {
    const found = targets([
      contract('A', [fn('test_Unit'), fn('testFuzz_One', 'uint256'), fn('invariant_Two'), fn('invariant_Six'), fn('helper', 'uint256')]),
      contract('Base', [fn('invariant_Three')], { bytecode: '0x' }),
      contract('StudioReplay', [fn('invariant_Two')]),
    ])
    expect(found.map((t) => [t.kind, t.fn])).toEqual([['invariant', 'invariant_Two'], ['fuzz', 'testFuzz_One']])
    expect(found[0].invariants).toEqual(['invariant_Two', 'invariant_Six'])
    expect(found.map(title)).toEqual(['A: 2 invariants', 'A.testFuzz_One (fuzz)'])
    expect(filters(found[0]).matchTest).toBe('^(invariant|statefulFuzz)')
    expect(filters(found[1])).toEqual({ matchPath: 'test/A.t.sol', matchContract: '^A$', matchTest: '^testFuzz_One\\(' })
  })
})

describe('readProgress', () => {
  it('reads pulses and failures from stderr and ignores the rest', () => {
    const lines = [
      'Warning: Replayed invariant failure from persisted file.',
      '{"timestamp":105,"event":"failure","invariant":"invariant_X","target":"t","reason":"assertion failed"}',
      '{"timestamp":105,"event":"pulse","contract":"c","metrics":{"cumulative_edges_seen":7,"corpus_count":4,"broken_invariants":1,"broken_assertions":1},"total_txs":1000,"worker":{"id":0,"count":1}}',
      '{"timestamp":110,"test":"testFuzz","metrics":{"cumulative_edges_seen":94,"corpus_count":93}}',
      '{"timestamp":110,"cut off',
    ].map((line) => ({ line }))
    const got = readProgress(lines, 100.4)
    expect(got.failures).toEqual([{ at: 5, invariant: 'invariant_X', reason: 'assertion failed' }])
    expect(got.samples).toEqual([
      { at: 5, edges: 7, corpus: 4, calls: 1000, broken: 2, workers: 1 },
      { at: 10, edges: 94, corpus: 93 },
    ])
  })
})

const entry: Entry = {
  path: '/x/worker0/corpus/a.json',
  sequence: [
    { sender: '0x1804c8ab1f12e6bbf3894d4083f33e07309d1f38', target: '0x5615deb798bb3e4dfa0139dfa1b3d433cc23b72f', calldata: '0x1003e2d2', decoded: { contract: 'Ctr', signature: 'add(uint256)', args: ['3'] } },
    { sender: '0x1804c8ab1f12e6bbf3894d4083f33e07309d1f38', target: '0x5615deb798bb3e4dfa0139dfa1b3d433cc23b72f', calldata: '0x12345678', value: '5', warp: '60' },
  ],
}
const target: Target = { id: 'x', kind: 'invariant', contract: 'CtrTest', path: 'test/sub/C.t.sol', fn: 'invariant_Small', signature: 'invariant_Small()', invariants: ['invariant_Small', 'invariant_Even'] }

describe('corpus entries', () => {
  it('decodes calls and writes a test that sends them in order', () => {
    expect(entryCalls(entry).map((c) => [c.func_name, c.args])).toEqual([['add', '3'], [undefined, undefined]])
    const code = entryTest(target, entry)
    expect(code).toContain('// 1. Ctr.add(3)')
    expect(code).toContain('// 2. target.0x12345678()')
    expect(code).toContain('vm.warp(block.timestamp + 60);')
    expect(code).toContain('.call{value: 5}(hex"12345678");')
    expect(code.indexOf('1003e2d2')).toBeLessThan(code.indexOf('12345678'))
    expect(code).toContain('    invariant_Small();\n    invariant_Even();\n}')
  })
  it('puts the replay contract next to the test it inherits', () => {
    const f = replayFile(target, entry)
    expect(f.path).toBe('test/sub/StudioReplay.t.sol')
    expect(f.code).toContain('import {CtrTest} from "./C.t.sol";')
    expect(f.code).toContain('contract StudioReplay is CtrTest {')
    expect(f.test).toBe('test_regression_invariants')
  })
  it('calls the test itself for a fuzz entry', () => {
    const code = entryTest({ ...target, kind: 'fuzz', fn: 'testFuzz_A', invariants: undefined }, { ...entry, sequence: [entry.sequence[0]] })
    expect(code).toContain('address(this).call(hex"1003e2d2")')
  })
})
