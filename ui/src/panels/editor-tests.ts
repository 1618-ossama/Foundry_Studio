// The tests of a Solidity file: where they are, found in its text, and how they last ended.
import type { TestRun } from '../store'
import { parseResult, type Status } from './tests-model'

export interface TestFunction { name: string; line: number; endLine: number }
export interface TestContract extends TestFunction { tests: TestFunction[] }

/** The text with comments and strings blanked, so that what is in them is not taken for code. */
const code = (text: string) => text.replace(/\/\/[^\n]*|\/\*[\s\S]*?(\*\/|$)|"(\\.|[^"\\\n])*"|'(\\.|[^'\\\n])*'/g, (m) => m.replace(/[^\n]/g, ' '))

/** The contracts that Forge can run, with their `test…` and `invariant_…` functions. */
export function findTests(text: string): TestContract[] {
  const src = code(text)
  const lineAt = (i: number) => src.slice(0, i).split('\n').length
  /** Where the block that opens at `open` ends. */
  const closing = (open: number) => {
    let depth = 0
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}' && --depth === 0) return i
    }
    return src.length
  }
  return [...src.matchAll(/(\babstract\s+)?\bcontract\s+([A-Za-z_$][\w$]*)[^{;]*\{/g)].flatMap((c) => {
    if (c[1]) return []
    const open = c.index + c[0].length - 1
    const end = closing(open)
    const tests: TestFunction[] = []
    for (const f of src.slice(open, end).matchAll(/\bfunction\s+((?:test|invariant_)[\w$]*)\s*\(([^{};]*)\{/g)) {
      if (!/\b(public|external)\b/.test(f[2])) continue
      const at = open + f.index
      tests.push({ name: f[1], line: lineAt(at), endLine: lineAt(closing(at + f[0].length - 1)) })
    }
    return tests.length ? [{ name: c[2], line: lineAt(c.index), endLine: lineAt(end), tests }] : []
  })
}

export interface Outcome { status: Status; reason?: string; opts: Record<string, unknown> }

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
        if (!here.has(key) || t.status === 'Failure') here.set(key, { status: t.status, reason: t.reason, opts: run.opts })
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
