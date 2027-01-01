import { parseAbi, toFunctionSelector } from 'viem'
import { describe, expect, it } from 'vitest'
import { again, allTests, escapeGlob, listed, matchFor, parseDuration, parseResult, reachesOutside, regressionTest, slim, testedNothing, toFrame, toShow, untested, untestedText, type Test, type Traces } from './tests-model'

const call = { sender: '0x1804c8ab1f12e6bbf3894d4083f33e07309d1f38', addr: '0x5615deb798bb3e4dfa0139dfa1b3d433cc23b72f', calldata: '0x371303c0', contract_name: 'test/A.t.sol:H', func_name: 'inc', args: '' }
const result = {
  'test/A.t.sol:T': {
    duration: '1s 2ms',
    test_results: {
      'invariant_a()': {
        status: 'Failure',
        invariant_predicate_results: [{ name: 'invariant_a', status: 'Success' }, { name: 'invariant_b', status: 'Failure', reason: 'b broke' }],
        invariant_failures: [{ name: 'invariant_b', counterexample: { Sequence: [84, [call, call]] } }],
        kind: { Invariant: { runs: 4, calls: 16, reverts: 2, metrics: {} } },
        traces: [],
        logs: [],
      },
    },
  },
}

describe('tests model', () => {
  it('shows what has begun to fail, and otherwise stays where you are', () => {
    const run = (s: string) => [...s].map((c, i) => ({ id: `t${i}`, status: c === 'x' ? 'Failure' : c === '-' ? 'Skipped' : 'Success' }) as Test)
    const shown = (now: string, at: string | null, before = '') => toShow(run(now), at, run(before))?.id
    expect([shown('-..', null), shown('-.x', null)]).toEqual(['t0', 't2'])
    // Nobody chose the skipped one: it was only the first.
    expect(shown('-.x', 't0', '-..')).toBe('t2')
    expect(shown('.xx', 't2', '..x')).toBe('t2') // the failure being worked on
    expect(shown('.x.', 't0', '.x.')).toBe('t0') // known, and left for another
    expect([shown('...', 't1', '.x.'), shown('..', 't7'), shown('', 't1')]).toEqual(['t1', 't0', undefined])
  })

  it('parses humantime durations', () => {
    expect(parseDuration('10ms 500µs')).toBeCloseTo(10.5)
    expect(parseDuration('1m 2s')).toBe(62_000)
  })

  it('gives each invariant of a shared campaign its own row and counterexample', () => {
    const [a, b] = allTests(parseResult(result))
    expect([a.fn, a.status, a.counterexample]).toEqual(['invariant_a', 'Success', undefined])
    expect([b.fn, b.status, b.reason, b.counterexample?.original, b.counterexample?.calls.length]).toEqual(['invariant_b', 'Failure', 'b broke', 84, 2])
  })

  it('replays a sequence then checks the invariant', () => {
    const code = regressionTest(allTests(parseResult(result))[1])
    expect(code).toContain('vm.prank(0x1804c8AB1F12E6bbf3894d4083f33e07309d1f38);')
    expect(code.match(/\.call\(hex"371303c0"\)/g)).toHaveLength(2)
    expect(code).toContain('    invariant_b();\n}')
  })

  it('selects failed tests by signature', () => {
    expect(matchFor(allTests(parseResult(result)))).toEqual({ matchContract: '^(T)$', matchTest: '^(invariant_a|invariant_b)\\(' })
  })

  it('drops traces from stored results', () => {
    expect(slim(result)['test/A.t.sol:T'].test_results['invariant_a()']).not.toHaveProperty('traces')
  })

  it('nests the call arena and keeps log positions', () => {
    const node = (children: number[], ordering: object[], logs: object[] = []) => ({ children, ordering, logs, trace: { kind: 'CALL', caller: '0x01', address: '0x02', data: '0x', gas_used: 5, success: true } })
    const frame = toFrame({ arena: [node([1], [{ Call: 0 }, { Log: 0 }], [{ raw_log: { topics: ['0xaa'], data: '0x' } }]), node([], [])] } as never)
    expect(frame.calls).toHaveLength(1)
    expect(frame.logs?.[0].position).toBe('0x1')
  })
})

it('a path as a glob matches only that path', () => {
  expect(escapeGlob('test/Vault.t.sol')).toBe('test/Vault.t.sol')
  // Both releases of Forge take these for the names they were made of.
  expect(['test/B[1].t.sol', 'test/a{b/C*?.t.sol'].map(escapeGlob)).toEqual(['test/B\\[1\\].t.sol', 'test/a\\{b/C\\*\\?.t.sol'])
})

describe('a pass that tested nothing', () => {
  /** The figures are those of Forge 1.10.1 and 1.11.0. */
  const campaign = (k: object, status = 'Success') => allTests(parseResult({ 'test/Inv.t.sol:Inv': { test_results: { 'invariant_zero()': { status, kind: { Invariant: { runs: 8, workers: 1, failed_corpus_replays: 0, ...k } } } } } }))[0]
  const m = (calls: number, reverts: number, discards = 0) => ({ calls, reverts, discards })
  const said = (t: Test) => { const u = untested(t); return u && [testedNothing(t), untestedText(u)] }

  it('is one in which every call reverted', () => {
    expect(said(campaign({ calls: 1160, reverts: 1160, metrics: { 'src/Locked.sol:Locked.deposit': m(579, 579), 'src/Locked.sol:Locked.withdraw': m(581, 581) } }))).toEqual([true, 'Each of the 1,160 calls reverted, so nothing was tested.'])
    // `show_metrics = false` in foundry.toml.
    expect(said(campaign({ calls: 40, reverts: 40, metrics: {} }))).toEqual([true, 'Each of the 40 calls reverted, so nothing was tested.'])
    // Turned away by vm.assume or reverted. The campaign's own count leaves out the first.
    expect(said(campaign({ calls: 160, reverts: 160, metrics: { 'test/Inv.t.sol:Picky.never': m(612, 0, 612), 'test/Inv.t.sol:Picky.rarely': m(625, 160, 465) } }))?.[0]).toBe(true)
    // With a depth of 0.
    expect(said(campaign({ calls: 0, reverts: 0, metrics: {} }))).toEqual([true, 'No call was made, so nothing was tested.'])
  })
  it('names the functions of which no call succeeded, where others did', () => {
    const half = campaign({ calls: 160, reverts: 51, metrics: { 'src/Locked.sol:Half.empty': m(57, 0), 'src/Locked.sol:Half.withdraw': m(51, 51), 'src/Locked.sol:Half.deposit': m(52, 0) } })
    expect(said(half)).toEqual([false, 'No call of Half.withdraw succeeded, so what it does was not tested.'])
    expect(untestedText({ nothing: false, calls: 9, never: ['A.a', 'A.b', 'A.c'] })).toBe('No call of A.a, A.b and A.c succeeded, so what they do was not tested.')
    expect(listed([])).toBe('')
  })
  it('is not said of anything else', () => {
    expect(said(campaign({ calls: 160, reverts: 51, metrics: {} }))).toBeUndefined()
    expect(said(campaign({ calls: 160, reverts: 159, metrics: { 'a:A.f': m(160, 159) } }))).toBeUndefined()
    expect(said(campaign({ calls: 160, reverts: 160, metrics: {} }, 'Failure'))).toBeUndefined()
    const other = allTests(parseResult({ 'test/A.t.sol:A': { test_results: { 'test_a()': { status: 'Success', kind: { Unit: { gas: 1 } } }, 'testFuzz_b(uint256)': { status: 'Success', kind: { Fuzz: { runs: 256, mean_gas: 1, median_gas: 1 } } } } } }))
    expect(other.map(said)).toEqual([undefined, undefined])
  })
  it('is what comes up after a run without failures', () => {
    const fine = { ...campaign({ calls: 9, reverts: 0, metrics: {} }), id: 'fine' }, empty = { ...campaign({ calls: 9, reverts: 9, metrics: {} }), id: 'empty' }, failed = { ...fine, id: 'failed', status: 'Failure' as const }
    expect([toShow([fine, empty], null)?.id, toShow([fine, empty, failed], null)?.id, toShow([fine, empty], 'fine')?.id]).toEqual(['empty', 'failed', 'fine'])
  })
})

describe('a run that is recorded before anybody asks', () => {
  const VM = '0x7109709ecfa91a80626ff3989d68f67f5b1dd12d'
  const cheats = parseAbi(['function prank(address)', 'function readFile(string) view returns (string)', 'function createSelectFork(string) returns (uint256)', 'function ffi(string[]) returns (bytes)', 'function envOr(string,uint256) view returns (uint256)'])
  const calls = (...to: [string, string][]): Traces => [['Setup', { arena: to.map(([address, data]) => ({ children: [], logs: [], trace: { address, data } })) }]] as unknown as Traces
  const call = (signature: string) => toFunctionSelector(`function ${signature}`) + '00'.repeat(32)
  it('is not one that leaves something behind, or depends on more than the sources', () => {
    expect(reachesOutside(calls([VM, call('prank(address)')], ['0x01', call('ffi(string[])')]), cheats)).toBe(false)
    for (const signature of ['ffi(string[])', 'readFile(string)', 'createSelectFork(string)', 'envOr(string,uint256)']) expect(reachesOutside(calls([VM, call('prank(address)')], [VM, call(signature)]), cheats), signature).toBe(true)
    // Another interface for the cheatcodes: nobody knows what it calls.
    expect(reachesOutside(calls([VM, '0x12345678']), undefined)).toBe(true)
  })
  it('asks for the same as the button, with the inputs that failed', () => {
    const t = allTests(parseResult(result)).find((x) => x.counterexample)!
    expect(again(t, { fuzzSeed: '0x1', fuzzRuns: 5, matchTest: 'old' })).toMatchObject({ fuzzRuns: 5, matchPath: t.path, matchContract: `^${t.contract}$` })
    expect(again({ ...t, counterexample: { sequence: false, calls: [{ calldata: '0x', fuzz_seed: '0x9' } as never] } }, { fuzzSeed: '0x1' }).fuzzSeed).toBe('0x9')
    expect(again({ ...t, counterexample: undefined }, { fuzzSeed: '0x1' }).fuzzSeed).toBe('0x1')
  })
})
