// Source lines of a recorded run: which steps begin a line, and how deep in calls each step is. Computed
// once for a run, so that going from line to line only looks things up.
import { disassemble, originalOffset, parseSourceMap, type Edit } from '../lib/evm'
import type { Contract } from '../types'
import { sharedRevert, type Analysis } from './dbg-trace'

/** A stretch of source up to `;`, `{` or `}`. Offsets are UTF-8 bytes, lines count from 1. */
export interface Statement {
  start: number
  /** Exclusive. */
  end: number
  line: number
  endLine: number
  /** Declares a function, modifier or contract: what maps to it is entry, exit or dispatch, not a line that runs. */
  head: boolean
  /**
   * The function it is in. 0 in modifiers and constructors, which run as part of something else, and outside;
   * -1 for the `_` where a modifier has the function run.
   */
  fn: number
}

const HEAD = /^(function|modifier|constructor|fallback|receive|contract|library|interface|abstract)$/
const WORD = /[\w$]/
const code = (c: string) => c.charCodeAt(0)
const [NL, SLASH, STAR, BACKSLASH, OPEN, CLOSE, BEGIN, END, SEMI] = ['\n', '/', '*', '\\', '(', ')', '{', '}', ';'].map(code)

/** Splits Solidity into statements. Only what tells them apart is understood; the compiler has judged the rest. */
export function statements(source: string): Statement[] {
  const b = new TextEncoder().encode(source)
  const out: Statement[] = []
  const blocks: { fn: number; asm: boolean }[] = []
  let line = 1, functions = 0, start = -1, from = 0, first = '', depth = 0
  const here = () => blocks[blocks.length - 1] ?? { fn: 0, asm: false }
  const finish = (end: number, head = false, fn = here().fn) => {
    if (start >= 0) out.push({ start, end, line: from, endLine: line, head, fn: first === '_' && !fn ? -1 : fn })
    start = -1
    depth = 0
  }
  const wordAt = (i: number) => { let w = ''; while (i < b.length && WORD.test(String.fromCharCode(b[i]))) w += String.fromCharCode(b[i++]); return w }
  /** `{value: 1}` belongs to a call. In assembly `x := 1` looks alike but for the `=`. */
  const options = (i: number) => /^\{\s*[\w$]+\s*:(?!=)/.test(new TextDecoder().decode(b.subarray(i, i + 80)))
  for (let i = 0; i < b.length; i++) {
    const c = b[i]
    if (c === NL) {
      // Assembly has no `;`: there a line is a statement, unless a bracket is open.
      if (here().asm && !depth) finish(i)
      line++
      continue
    }
    if (c <= 32) continue
    if (c === SLASH && b[i + 1] === SLASH) { while (i + 1 < b.length && b[i + 1] !== NL) i++; continue }
    if (c === SLASH && b[i + 1] === STAR) {
      for (i += 2; i < b.length && !(b[i] === STAR && b[i + 1] === SLASH); i++) if (b[i] === NL) line++
      i++
      continue
    }
    if (start < 0 && c !== SEMI && c !== BEGIN && c !== END) {
      ;[start, from, first] = [i, line, wordAt(i)]
      if (first === 'else') { finish(i + 4); i += 3; continue }
    }
    if (c === 34 || c === 39) {
      for (i++; i < b.length && b[i] !== c && b[i] !== NL; i++) if (b[i] === BACKSLASH) i++
    } else if (c === OPEN || c === 91) depth++
    else if (c === CLOSE || c === 93) {
      // What follows `if (…)` is a statement of its own, also without braces.
      if (--depth <= 0 && !here().asm && /^(if|for|while)$/.test(first)) finish(i + 1)
    } else if (c === BEGIN) {
      if (depth || (start >= 0 && !here().asm && options(i))) { depth++; continue }
      const outer = here()
      const opens = start >= 0 ? first : ''
      const fn = /^(function|fallback|receive)$/.test(opens) ? ++functions : HEAD.test(opens) ? 0 : outer.fn
      finish(i + 1, HEAD.test(opens), fn)
      blocks.push({ fn, asm: outer.asm || opens === 'assembly' })
    } else if (c === END) {
      if (depth) { depth--; continue }
      finish(i)
      blocks.pop()
    } else if (c === SEMI && !depth) finish(i + 1)
  }
  finish(b.length)
  return out
}

export interface Place { path: string; line: number; endLine: number; /** What `line` says. */ text: string; /** Of the project itself, not of a library. */ own: boolean }
/** A file a source map points to. */
export interface SourceFile { path: string; text: string; edits?: Edit[]; own: boolean }
export type FileOf = (c: Contract, file: number) => SourceFile | undefined

/** By pc of one contract's code. `place` is an index into the places, 0 for none. */
interface Table { place: Int32Array; fn: Int32Array; jump: Uint8Array }
const IN = 1, OUT = 2

/** Where each step is, by the frame it is in. */
export interface Lines {
  /** By number; the first is unused, because 0 means no line. */
  places: Place[]
  /** Lines with code of the contracts that ran, by path, in order. */
  code: Map<string, number[]>
  /** Every line, and only those outside libraries. */
  all: Stops
  own: Stops
}
export interface Stops {
  /** The place each step belongs to, 0 for none. */
  at: Int32Array
  /** How many calls deep each step is, internal ones included. Only comparisons mean something. */
  level: Int32Array
  /** Steps that begin a line, in order. */
  stops: Int32Array
}

const split = new Map<string, Statement[]>()
function statementsOf(text: string): Statement[] {
  if (!split.has(text)) {
    // Runs of one project share their files; more than that need not be kept.
    if (split.size > 200) split.clear()
    split.set(text, statements(text))
  }
  return split.get(text)!
}

/** The statement a compiled range is part of: not one around it, such as a whole loop or function. */
export function statementAt(list: Statement[], start: number, end: number): Statement | undefined {
  let lo = 0, hi = list.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (list[mid].start <= start) lo = mid + 1
    else hi = mid - 1
  }
  const s = list[hi]
  return s && !s.head && start < s.end && end <= s.end ? s : undefined
}

export function linesOf(run: Analysis, codeOf: (frame: number) => Contract | undefined, fileOf: FileOf): Lines {
  const places: Place[] = [{ path: '', line: 0, endLine: 0, text: '', own: false }]
  const texts = new Map<string, string[]>()
  const known = new Map<string, number>()
  const place = (f: SourceFile, s: Statement) => {
    const key = `${s.line}:${f.path}`
    if (!texts.has(f.text)) texts.set(f.text, f.text.split('\n'))
    if (!known.has(key)) known.set(key, places.push({ path: f.path, line: s.line, endLine: s.endLine, text: texts.get(f.text)![s.line - 1].trim(), own: f.own }) - 1)
    const n = known.get(key)!
    places[n].endLine = Math.max(places[n].endLine, s.endLine)
    return n
  }
  // Functions are numbered file by file.
  const firstFn = new Map<string, number>()
  let functions = 0
  const table = (c: Contract): Table => {
    const ranges = parseSourceMap(c.sourceMap)
    const size = c.deployedBytecode.length >> 1
    const t: Table = { place: new Int32Array(size), fn: new Int32Array(size), jump: new Uint8Array(size) }
    for (const { pc, index } of disassemble(c.deployedBytecode)) {
      const r = ranges[index]
      if (!r) break
      t.jump[pc] = r.jump === 'i' ? IN : r.jump === 'o' ? OUT : 0
      const f = r.file < 0 ? undefined : fileOf(c, r.file)
      if (!f) continue
      const list = statementsOf(f.text)
      const s = statementAt(list, originalOffset(r.start, f.edits), originalOffset(r.start + r.length, f.edits))
      if (!s) continue
      if (!firstFn.has(f.path)) {
        firstFn.set(f.path, functions)
        functions += list.reduce((n, x) => Math.max(n, x.fn), 0)
      }
      t.place[pc] = place(f, s)
      t.fn[pc] = s.fn > 0 ? s.fn + firstFn.get(f.path)! : s.fn
    }
    return t
  }
  const tables = new Map<Contract, Table>()
  const byFrame = run.frames.map((f) => {
    const c = codeOf(f.id)
    if (!c?.sourceMap) return
    if (!tables.has(c)) tables.set(c, table(c))
    return tables.get(c)
  })
  const lines = new Map<string, number[]>()
  for (const p of places.slice(1)) lines.set(p.path, [...(lines.get(p.path) ?? []), p.line])
  for (const l of lines.values()) l.sort((a, b) => a - b)
  return { places, code: lines, all: walk(run, byFrame, () => true), own: walk(run, byFrame, (n) => places[n].own) }
}

/** Instructions in a row that belong to one line. */
interface Visit { step: number; place: number; /** It does something, and not only move values on the stack. */ real: boolean; /** In a modifier or constructor. */ part: boolean }
/** One function that is running. */
interface Activation {
  level: number
  /** The pc it returns to; -1 if it was not entered by a jump that says so. */
  ret: number
  fn: number
  /** The line it is at, and the last it stopped at. */
  last: number
  stop: number
  /** Steps are missing before it, so it may have been on its line for a while. */
  late: boolean
  /** Since it began, or came to an instruction that it had run before, as in a loop. */
  visits: Visit[]
  ran: Set<number>
  /** Made by the compiler for several statements. It maps to the first of them, whichever is running. */
  helper: boolean
}

/** Room for functions that were entered in steps left out, and return in those shown. */
const SLACK = 1 << 12
const SHUFFLE = /^(PUSH\d+|DUP(\d+|N)|SWAP(\d+|N)|EXCHANGE|POP|JUMPDEST|JUMP)$/
const LEAVE = /^(SWAP(\d+|N)|EXCHANGE|POP|JUMPDEST|JUMP)$/

function walk({ steps, frames, frameOf }: Analysis, tables: (Table | undefined)[], shown: (place: number) => boolean): Stops {
  const at = new Int32Array(steps.length), level = new Int32Array(steps.length)
  const stops: number[] = []
  const open: Activation[][] = []
  const top = (f: number) => open[f][open[f].length - 1]
  const enter = (level: number, more?: Partial<Activation>): Activation => ({ level, ret: -1, fn: 0, last: 0, stop: 0, late: false, visits: [], ran: new Set(), helper: false, ...more })
  /**
   * Which visits are stops. The optimizer moves instructions between lines, so outside a loop a line has
   * run once however often it is visited, and it began where it first did something.
   */
  const settle = (a: Activation) => {
    const best = new Map<number, Visit>()
    for (const v of a.visits) if (!best.get(v.place)?.real) best.set(v.place, v)
    for (const v of a.visits) {
      if (best.get(v.place) !== v && !(v.real && v.part)) continue
      if (v.place !== a.stop) stops.push(v.step)
      a.stop = v.place
    }
    a.visits = []
    a.ran.clear()
  }
  const leave = (f: number, count: number) => { while (open[f].length > count) settle(open[f].pop()!) }
  const jumpsBack = (i: number) => /^JUMPI?$/.test(steps[i].op) && frameOf[i + 1] === frameOf[i] && steps[i + 1].pc < steps[i].pc && !steps[i + 1].gap
  /** The end of a revert may be shared by several statements; the one that jumped there is still running. */
  let shared = -1
  let end = 0, line = 0
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i], f = frameOf[i], t = tables[f]
    if (!open[f]) {
      const parent = frames[f].parent
      open[f] = [enter((parent < 0 || !open[parent] ? 0 : top(parent).level + 1) + (s.gap ? SLACK : 0), { late: !!s.gap })]
    }
    if (!t) { level[i] = top(f).level; end = i + 1; continue }
    if (s.op === 'JUMPDEST' && sharedRevert(steps, i)) shared = i + 8
    if (i >= end) {
      const n = i < shared ? 0 : t.place[s.pc]
      let real = false, leaving = true
      for (end = i; end < steps.length && frameOf[end] === f && t.place[steps[end].pc] === n; ) {
        const { op, pc } = steps[end], jump = op === 'JUMP' ? t.jump[pc] : 0
        real ||= jump === IN || !SHUFFLE.test(op)
        leaving &&= jump !== IN && LEAVE.test(op)
        end++
        if (jump || jumpsBack(end - 1)) break
      }
      if (i < shared) end = Math.min(end, shared)
      line = 0
      // Alike ends of functions are merged, and then map to a function that is not running.
      if (n && !top(f).helper && !(leaving && n !== top(f).last)) {
        const fn = t.fn[s.pc]
        let a = top(f)
        if (fn > 0 && !a.fn) a.fn = fn
        else if (fn > 0 && a.fn !== fn) {
          // The optimizer has put one function inside the other: this is a call, or the return from one.
          const back = open[f].findLastIndex((x) => x.fn === fn)
          if (back >= 0) leave(f, back + 1)
          else open[f].push(enter(a.level + 1, { fn }))
          a = top(f)
        }
        if (a.ran.has(s.pc)) {
          settle(a)
          a.last = 0
        }
        for (let k = i; k < end; k++) a.ran.add(steps[k].pc)
        if (shown(n)) {
          line = n
          if (a.late) [a.late, a.stop] = [false, n]
          else if (n !== a.last) {
            // A getter is reached by a jump from its own line.
            if (!fn && !a.last && open[f].at(-2)?.last === n) a.stop = n
            a.visits.push({ step: i, place: n, real, part: fn <= 0 })
          } else if (real && a.visits.length) a.visits[a.visits.length - 1].real = true
          a.last = n
        }
      }
    }
    at[i] = line
    level[i] = top(f).level
    if (frameOf[i + 1] !== f || steps[i + 1].gap) continue
    const jump = s.op === 'JUMP' ? t.jump[s.pc] : 0
    // Compiled via IR, a modifier calls the function's body, which still is on the same level to the reader.
    if (jump === IN) open[f].push(enter(level[i] + (t.fn[s.pc] < 0 ? 0 : 1), { ret: s.pc + 1, helper: t.fn[steps[i + 1].pc] > 0 }))
    else if (jump === OUT) {
      const acts = open[f], back = acts.findLastIndex((a) => a.ret === steps[i + 1].pc)
      if (back > 0) leave(f, back)
      else if (acts.length > 1) {
        while (acts.length > 2 && top(f).ret < 0) leave(f, acts.length - 1)
        leave(f, acts.length - 1)
      } else if (frames[f].partial) {
        leave(f, 0)
        acts.push(enter(level[i] - 1, { late: true }))
      }
    }
  }
  for (const f of open.keys()) if (open[f]) leave(f, 0)
  return { at, level, stops: Int32Array.from(stops).sort() }
}

/** The number of stops before step `i`. */
export function before(stops: Int32Array, i: number): number {
  let lo = 0, hi = stops.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (stops[mid] < i) lo = mid + 1
    else hi = mid
  }
  return lo
}

export type How = 'over' | 'into' | 'out'
/** Where a step by line from step `i` ends, -1 if there is no such line. */
export function stepLine({ at, level, stops }: Stops, { frames, frameOf }: Pick<Analysis, 'frames' | 'frameOf'>, i: number, how: How, dir: 1 | -1): number {
  const frame = frameOf[i]
  const line = (most: number) => { for (let k = i; k >= frames[frame].start; k--) if (at[k] && frameOf[k] === frame && level[k] <= most) return k; return -1 }
  // Between two lines, the one before counts. At the start of a call there is none, and its first line is
  // next; at its end the function has returned, and its last line is the one before.
  let k = line(level[i])
  if (k < 0 && dir < 0) k = line(Infinity)
  const inside = k >= 0
  const from = inside ? level[k] : level[i]
  if (dir > 0 && how === 'out') {
    for (let n = i + 1; n < at.length; n++) if (at[n] && level[n] < from) return n
    return -1
  }
  const fits = (n: number) => how === 'into' || (how === 'out' ? level[n] < from : level[n] <= from || (!inside && dir > 0))
  for (let n = before(stops, dir > 0 ? i + 1 : i) - (dir > 0 ? 0 : 1); n >= 0 && n < stops.length; n += dir) if (fits(stops[n])) return stops[n]
  return -1
}

/** The next step, or the one before, that begins one of `places`. -1 if there is none. */
export function stopAt({ at, stops }: Stops, i: number, places: Set<number>, dir: 1 | -1): number {
  for (let n = before(stops, dir > 0 ? i + 1 : i) - (dir > 0 ? 0 : 1); n >= 0 && n < stops.length; n += dir) if (places.has(at[stops[n]])) return stops[n]
  return -1
}

/** The first line with code at or after `line`, where a breakpoint there takes effect. */
export const codeLine = (l: Lines, path: string, line: number): number | undefined => l.code.get(path)?.find((n) => n >= line)
