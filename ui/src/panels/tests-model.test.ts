import { describe, expect, it } from 'vitest'
import { allTests, escapeGlob, matchFor, parseDuration, parseResult, regressionTest, slim, toFrame, toShow, type Test } from './tests-model'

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
