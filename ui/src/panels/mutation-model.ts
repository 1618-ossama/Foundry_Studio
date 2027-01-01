// What a surviving mutant says about the tests.
import { keccak256, toHex } from 'viem'
import type { MutationResult, Survivor } from './tests-state'

const OPERATOR = /[<>=!+\-*/%&|^~]/
export interface Change { before: string; from: string; to: string; after: string }

/** The part of an expression a mutant changed. Operators are never cut in half: `>` became `>=`, not nothing `=`. */
export function change(original: string, mutant: string): Change {
  let a = 0
  while (a < original.length && a < mutant.length && original[a] === mutant[a]) a++
  let b = 0
  while (b < original.length - a && b < mutant.length - a && original.at(-1 - b) === mutant.at(-1 - b)) b++
  while (a > 0 && OPERATOR.test(original[a - 1])) a--
  while (b > 0 && OPERATOR.test(original[original.length - b])) b--
  return { before: original.slice(0, a), from: original.slice(a, original.length - b), to: mutant.slice(a, mutant.length - b), after: original.slice(original.length - b) }
}

const COMPARISON = /^(<|>|<=|>=|==|!=)$/
/** Which test would have noticed. */
export function advice({ original, mutant }: Pick<Survivor, 'original' | 'mutant'>): string {
  const { from, to } = change(original, mutant)
  if (mutant.replace(/\s/g, '') === '{}') return 'The whole function can do nothing and every test still passes. Call it and assert on what it should have changed.'
  if (/^(require|assert)\s*\(\s*true\b/.test(mutant)) return 'This check can be removed. Add a test that breaks the rule and expects the revert, with vm.expectRevert.'
  if (/^(require|assert)\b/.test(mutant)) return 'No test gets past this check. Add one that calls the function with valid input.'
  if (/^delete\b/.test(original)) return 'Nothing notices that the value is no longer cleared. Read it after the call and assert that it is empty.'
  if (COMPARISON.test(from) && COMPARISON.test(to)) return 'No test tells the two comparisons apart. Test the boundary: both sides equal, then one more and one less.'
  if (/=\s*(0x0+|0|false|true)\b\s*$/.test(mutant) || /^(0x0+|0|false|true)$/.test(mutant.trim())) return 'The value written here is never checked. Read it back and assert on it.'
  if (OPERATOR.test(from) || OPERATOR.test(to)) return 'Every tested input gives the same result either way. Use other numbers, and call the function twice so the starting value is not zero.'
  return 'No test depends on this expression. Assert on the result it leads to.'
}

export interface LineGroup { line: number; survivors: Survivor[] }
export function byLine(survivors: Survivor[]): LineGroup[] {
  const lines = new Map<number, Survivor[]>()
  for (const s of survivors) lines.set(s.line, [...(lines.get(s.line) ?? []), s])
  return [...lines].sort(([a], [b]) => a - b).map(([line, survivors]) => ({ line, survivors }))
}

const FUNCTION = /^\s*(function|constructor|modifier|receive|fallback)\b/
/** `text` without comments and strings, with every character still in its place. */
const bare = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/.*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (m) => m.replace(/[^\n]/g, ' '))
/** The lines of the function that `line` is in, or that line alone if it is in none. Both 1-based. */
export function functionAround(source: string, line: number): { start: number; end: number } {
  const lines = bare(source).split('\n')
  for (let start = line - 1; start >= 0; start--) {
    if (!FUNCTION.test(lines[start])) continue
    let depth = 0
    for (let i = start; i < lines.length; i++) {
      for (const c of lines[i]) {
        if (c === '{') depth++
        else if (c === '}' && --depth === 0) return i >= line - 1 ? { start: start + 1, end: i + 1 } : { start: line, end: line }
        else if (c === ';' && !depth) return { start: line, end: line } // declared without a body
      }
    }
  }
  return { start: line, end: line }
}

/**
 * What a mark as equivalent is about: this change at this place of the function as it is now. It holds when
 * the function moves, and not once anything in it changes: then the reason for the mark may be gone.
 */
export function identity(source: string, s: Survivor): string {
  const { start, end } = functionAround(source, s.line)
  const text = source.split('\n').slice(start - 1, end).map((l) => l.trim())
  const indent = /^\s*/.exec(source.split('\n')[s.line - 1] ?? '')![0].length
  return keccak256(toHex(JSON.stringify([s.file, text, s.line - start, s.column - indent, s.original, s.mutant])))
}

/** The part of a result that is about some of the lines. Nothing if it cannot be counted, as forge's records by line are missing. */
export function within({ summary, survivors, lines }: MutationResult, wanted: (line: number) => boolean): MutationResult | undefined {
  if (!lines) return
  const some = lines.filter((l) => wanted(l.line)), sum = (key: 'caught' | 'survived') => some.reduce((n, l) => n + l[key], 0)
  const killed = sum('caught'), survived = sum('survived'), total = killed + survived
  return { survivors: survivors.filter((s) => wanted(s.line)), lines: some, summary: { total, killed, survived, invalid: 0, skipped: 0, timed_out: 0, mutation_score: total ? (killed * 100) / total : 100, duration_secs: summary.duration_secs } }
}

/** The share of changes caught, in percent, leaving out those marked as equivalent. */
export function scoreWithout(n: { killed: number; survived: number; mutation_score: number }, marked: number): number {
  // What forge divides by, whatever it counts besides these two.
  const of = n.mutation_score > 0 ? (n.killed * 100) / n.mutation_score : n.killed + n.survived
  return of - marked > 0 ? Math.min(100, (n.killed * 100) / (of - marked)) : 100
}
