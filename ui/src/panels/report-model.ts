// What goes into a saved report. The backend takes out remote URLs, keys and home paths besides.
import type { TestRun } from '../store'
import { wall } from '../lib/format'
import { allTests, counts, parseResult, testedNothing, untested } from './tests-model'
import type { Mutation, Survivor } from './tests-state'

/**
 * The form of the tests report. Not forge's own JSON: that holds the traces of every run, where values
 * read with cheatcodes such as vm.envString sit as hex, which nothing could reliably take out again.
 */
export function testReport({ at, label, ms, opts, result }: TestRun) {
  const tests = allTests(parseResult(result))
  const n = counts(tests)
  const { forkUrl, ...conditions } = opts
  return {
    format: 'foundry-studio/tests', version: 1,
    ran: new Date(at).toISOString(), label, durationMs: ms,
    conditions: { ...conditions, ...(forkUrl ? { forked: true } : {}) },
    // Those that tested nothing are among the passed ones.
    summary: { passed: n.Success, failed: n.Failure, skipped: n.Skipped, testedNothing: tests.filter(testedNothing).length },
    tests: tests.map((t) => ({
      file: t.path, contract: t.contract, name: t.name, kind: t.kind, status: t.status, reason: t.reason,
      gas: t.gas, runs: t.runs, medianGas: t.median, calls: t.calls, reverts: t.reverts,
      testedNothing: testedNothing(t) || undefined, neverSucceeded: untested(t)?.never,
      counterexample: t.counterexample?.calls.map((c) => ({ contract: c.contract_name, function: c.signature, args: c.args, sender: c.sender, value: c.value, calldata: c.calldata })),
    })),
  }
}

/** `equivalent` are the survivors the user has marked. */
export const mutationReport = ({ file, filtered, solar, since, result }: Mutation, equivalent: Survivor[]) => ({
  format: 'foundry-studio/mutation', version: 1, file, filteredTests: !!filtered, ...(solar && { compiler: 'solar' }), ...(since !== undefined && { changedSince: since }), ...result!,
  survivors: result!.survivors.map((s) => (equivalent.includes(s) ? { ...s, equivalent: true } : s)),
})

const two = (n: number) => String(n).padStart(2, '0')
/** Local time, in a form that can be part of a file name. */
export const stamp = (d: Date) => {
  const w = wall(d.getTime())
  return `${w.getUTCFullYear()}-${two(w.getUTCMonth() + 1)}-${two(w.getUTCDate())}_${two(w.getUTCHours())}-${two(w.getUTCMinutes())}-${two(w.getUTCSeconds())}`
}
