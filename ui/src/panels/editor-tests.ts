// The tests of a Solidity file: where they are, found in its text, and how they last ended.
import { outline } from '../lib/solidity'
import type { TestRun } from '../store'
import { parseResult, testedNothing, untested, untestedText, type Status, type Test } from './tests-model'

export interface TestFunction { name: string; line: number; endLine: number }
export interface TestContract extends TestFunction { tests: TestFunction[] }

/** The contracts that Forge can run, with their `test…` and `invariant_…` functions. */
export const findTests = (text: string): TestContract[] => outline(text).flatMap((c) => {
  if (c.kind !== 'contract' || c.abstract) return []
  const tests = c.blocks
    .filter((f) => f.kind === 'function' && /^(test|invariant_)/.test(f.name) && f.body !== undefined && /\b(public|external)\b/.test(f.head))
    .map((f): TestFunction => ({ name: f.name.split('(')[0], line: f.line, endLine: f.endLine }))
  return tests.length ? [{ name: c.name, line: c.line, endLine: c.endLine, tests }] : []
})

export interface Outcome { test: Test; status: Status; reason?: string; /** Why this pass says nothing, if so. */ nothing?: string; opts: Record<string, unknown> }

/** By `Contract.function`, what the latest run that had it says about the tests of the file at `path`. */
export function outcomes(runs: TestRun[], path: string): Map<string, Outcome> {
  const found = new Map<string, Outcome>()
  for (const run of [...runs].reverse()) {
    for (const suite of parseResult(run.result)) {
      if (suite.path !== path) continue
      const here = new Map<string, Outcome>()
      for (const t of suite.tests) {
        const key = `${suite.contract}.${t.fn}`
        // Several rows can stand for one function; any failure counts.
        if (!here.has(key) || t.status === 'Failure') here.set(key, { test: t, status: t.status, reason: t.reason, nothing: testedNothing(t) ? untestedText(untested(t)!) : undefined, opts: run.opts })
      }
      for (const [key, o] of here) if (!found.has(key)) found.set(key, o)
    }
  }
  return found
}

/** A test's own outcome; a failed `setUp` fails all of its contract. */
export function outcomeOf(found: Map<string, Outcome>, contract: string, test: string): Outcome | undefined {
  return found.get(`${contract}.${test}`) ?? found.get(`${contract}.setUp`)
}
