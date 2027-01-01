import { describe, expect, it } from 'vitest'
import { mutationReport, stamp, testReport } from './report-model'

describe('saved reports', () => {
  it('has the results and conditions of a test run, but neither traces, logs nor the fork URL', () => {
    const result = {
      'test/A.t.sol:ATest': {
        duration: '2ms',
        test_results: {
          'testFuzz_a(uint256)': {
            status: 'Failure', reason: 'too big', kind: { Fuzz: { runs: 7, median_gas: 100 } }, traces: [['Execution', { secret: 1 }]], decoded_logs: ['a log'],
            counterexample: { Single: { sender: '0x01', calldata: '0x02', contract_name: 'ATest', signature: 'testFuzz_a(uint256)', args: '5' } },
          },
          'test_b()': { status: 'Success', kind: { Unit: { gas: 9 } } },
        },
      },
    }
    const report = testReport({ at: 0, label: 'all tests', ms: 12, opts: { fuzzSeed: '0x1', forkUrl: 'https://rpc.example/key', forkBlock: 3 }, result })
    expect(report).toMatchObject({ format: 'foundry-studio/tests', version: 1, ran: '1970-01-01T00:00:00.000Z', summary: { passed: 1, failed: 1, skipped: 0 }, conditions: { fuzzSeed: '0x1', forkBlock: 3, forked: true } })
    expect(report.tests[0]).toMatchObject({ file: 'test/A.t.sol', contract: 'ATest', status: 'Failure', reason: 'too big', runs: 7, medianGas: 100, counterexample: [{ function: 'testFuzz_a(uint256)', args: '5' }] })
    const text = JSON.stringify(report)
    for (const absent of ['rpc.example', 'secret', 'a log']) expect(text).not.toContain(absent)
  })
  it('names files after the local time, and keeps the mutation result whole', () => {
    expect(stamp(new Date(2026, 0, 2, 3, 4, 5))).toBe('2026-01-02_03-04-05')
    const result = { summary: { total: 1 }, survivors: [], lines: null }
    expect(mutationReport({ file: 'src/A.sol', running: false, source: 'contract', result: result as never }, [])).toEqual({ format: 'foundry-studio/mutation', version: 1, file: 'src/A.sol', filteredTests: false, ...result })
    expect(mutationReport({ file: 'src/A.sol', running: false, solar: true, since: 'v1', result: result as never }, [])).toMatchObject({ compiler: 'solar', changedSince: 'v1' })
  })
})
