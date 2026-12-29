export interface FileCoverage {
  file: string
  lines: [line: number, hits: number][]
  functions: { name: string; hits: number }[]
  branches?: number
  branchesHit?: number
  /** One entry for each way a condition can go, from lcov's BRDA. No hits means it was never reached. */
  arms?: Arm[]
}
export type Arm = [line: number, block: number, arm: number, hits: number | null]
export interface CoverageRun { files: FileCoverage[]; /** As forge wrote it. */ lcov: string }
export interface Ratio { hit: number; total: number }

/** An empty set counts as fully covered: there is nothing left to test. */
export const share = (r: Ratio) => (r.total ? r.hit / r.total : 1)
export const pct = (r: Ratio) => (r.total ? `${(Math.floor(share(r) * 1000) / 10).toFixed(1)}%` : 'n/a')

export const ratios = (files: FileCoverage[]) => {
  const count = <T>(items: T[], hit: (x: T) => boolean): Ratio => ({ hit: items.filter(hit).length, total: items.length })
  return {
    lines: count(files.flatMap((f) => f.lines), ([, h]) => h > 0),
    functions: count(files.flatMap((f) => f.functions), (f) => f.hits > 0),
    branches: files.reduce((r, f) => ({ hit: r.hit + (f.branchesHit ?? 0), total: r.total + (f.branches ?? 0) }), { hit: 0, total: 0 }),
  }
}

export const isSupport = (file: string, testDir = 'test') =>
  /\.[ts]\.sol$/.test(file) || file.startsWith('script/') || file.startsWith(`${testDir.replace(/\/$/, '')}/`)

export const leastCovered = (files: FileCoverage[]) =>
  [...files].sort((a, b) => share(ratios([a]).lines) - share(ratios([b]).lines) || a.file.localeCompare(b.file))

/** The next line with zero hits after `current`, wrapping around. */
export const nextUncovered = (lines: FileCoverage['lines'], current = 0) =>
  nextOf(lines.filter(([, h]) => h === 0).map(([n]) => n).sort((a, b) => a - b), current)

/** Line declaring `Contract.function` in `source`, best effort. */
export function declarationLine(source: string, qualified: string): number | undefined {
  const [contract, fn] = qualified.split('.')
  const lines = source.split('\n')
  const start = Math.max(0, lines.findIndex((l) => new RegExp(`\\b(contract|library)\\s+${contract}\\b`).test(l)))
  const re = fn === 'constructor' || fn === 'receive' || fn === 'fallback' ? new RegExp(`\\b${fn}\\s*\\(`) : new RegExp(`\\bfunction\\s+${fn}\\b`)
  const at = lines.findIndex((l, i) => i >= start && re.test(l))
  return at < 0 ? undefined : at + 1
}

/** Lines that ran and have a way through them that never did. */
export function partlyCovered({ lines, arms = [] }: FileCoverage): number[] {
  const ran = new Map(lines)
  const found = new Set(arms.filter(([, , , h]) => !h).map(([n]) => n))
  return [...found].filter((n) => ran.get(n)).sort((a, b) => a - b)
}

/** The next of `lines` (sorted) after `current`, wrapping around. */
export const nextOf = (lines: number[], current = 0): number | undefined => lines.find((n) => n > current) ?? lines[0]

type Construct = 'require' | 'if' | 'ternary'
/** What makes the branch of a source line, if the line has exactly one thing that could. */
function construct(line: string): Construct | undefined {
  const code = line.replace(/"(\\.|[^"\\])*"|'(\\.|[^'\\])*'|\/\*.*?\*\//g, '""').replace(/\/\/.*|\/\*.*/, '')
  const found = [...code.matchAll(/\brequire\s*\(|\bif\b|\?|\btry\b/g)].map((m) => m[0])
  if (found.length !== 1 || found[0] === 'try') return
  return found[0] === 'if' ? 'if' : found[0] === '?' ? 'ternary' : 'require'
}

/**
 * Which arm is which, as forge 1.10.1 and 1.11.0 number them (ui/e2e/testing.mjs checks each): what arm 0 and
 * arm 1 mean for the condition. A ternary is the other way round from the rest.
 */
const ARMS: Record<Construct, [boolean, boolean]> = { require: [false, true], if: [true, false], ternary: [false, true] }

/** What never ran on a partly covered line, in words. `text` is the source of that line. */
export function explainArms(arms: Arm[], line: number, text: string): string | undefined {
  const here = arms.filter(([n]) => n === line)
  const never = here.filter(([, , , h]) => !h)
  if (!never.length) return
  if (never.every(([, , , h]) => h === null)) return 'This line ran, but never got as far as its condition.'
  const kind = new Set(here.map(([, block]) => block)).size === 1 ? construct(text) : undefined
  // Of an `if` without `else`, and `if (…) revert`, forge reports only the arm that is taken.
  if (here.length === 1) return kind === 'if' ? 'The condition of this if was never true.' : 'The one outcome forge reports here never ran.'
  if (kind && here.length === 2) {
    const arm = never[0][2]
    const value = ARMS[kind][arm]
    if (never.length === 1 && value !== undefined) {
      if (kind === 'require') return value ? 'This require never passed: its condition was never true.' : 'This require never failed: no test made its condition false.'
      return `The condition ${kind === 'if' ? 'of this if' : 'before ?'} was never ${value}.`
    }
  }
  if (never.length === here.length) return `None of the ${here.length} outcomes on this line ran.`
  return `${never.length} of ${here.length} outcomes on this line never ran.`
}
