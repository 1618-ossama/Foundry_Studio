/**
 * Puts two executions side by side. Call frames are matched first; inside a pair of frames the
 * steps each frame ran itself are matched by program counter, or by opcode when the two ran
 * different bytecode. Nothing here is quadratic in the length of a trace.
 */
import type { Hex } from 'viem'
import { pad32, type Step } from '../lib/evm'
import { memSlice, top, type Analysis, type Frame } from './dbg-trace'

export const SAME = 0, VALUE = 1, ONLY_A = 2, ONLY_B = 3

/** One frame of one run, or a matched frame of each; -1 where there is none. */
export interface FramePair { a: number; b: number; depth: number; /** First row of the pair. */ row: number }

export interface Alignment {
  /** Step index of each row in either run; -1 where the run has no step there. */
  a: Int32Array
  b: Int32Array
  /** SAME, VALUE, ONLY_A or ONLY_B per row. */
  kind: Uint8Array
  /** Call tree in execution order. */
  frames: FramePair[]
  /** First row where one run executes something the other does not; -1 if never. */
  split: number
  /** First row where the same instruction sees different values; -1 if never. */
  value: number
  /** Rows where a difference begins. */
  changes: number[]
  /** Some matched frames ran different bytecode, so they were matched by opcode. */
  codeDiffers: boolean
}

/** Edits the exact diff may need before the local resynchronising one takes over. */
const MAX_EDITS = 1200
const WINDOW = 160

/** For each item of `a`, the index of its partner in `b`, or -1. Partners keep their order. */
export function match(a: Int32Array, b: Int32Array, out = new Int32Array(a.length).fill(-1), aOff = 0, bOff = 0): Int32Array {
  let n = a.length, m = b.length, start = 0
  while (start < n && start < m && a[start] === b[start]) out[aOff + start] = bOff + start++
  while (n > start && m > start && a[n - 1] === b[m - 1]) out[aOff + --n] = bOff + --m
  if (start === n || start === m) return out
  const x = a.subarray(start, n), y = b.subarray(start, m)
  if (!myers(x, y, out, aOff + start, bOff + start)) resync(x, y, out, aOff + start, bOff + start)
  return out
}

/** Myers' shortest edit script; false when the two differ by more than MAX_EDITS. */
function myers(a: Int32Array, b: Int32Array, out: Int32Array, aOff: number, bOff: number): boolean {
  const n = a.length, m = b.length
  if (Math.abs(n - m) > MAX_EDITS) return false
  const max = Math.min(n + m, MAX_EDITS)
  const v = new Int32Array(2 * max + 2)
  const history: Int32Array[] = []
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[max + k - 1] < v[max + k + 1]) ? v[max + k + 1] : v[max + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) { x++; y++ }
      v[max + k] = x
      if (x >= n && y >= m) {
        backtrack(history, n, m, d, out, aOff, bOff)
        return true
      }
    }
    // Diagonals -d..d as they are after round d.
    history.push(v.slice(max - d, max + d + 1))
  }
  return false
}

function backtrack(history: Int32Array[], x: number, y: number, d: number, out: Int32Array, aOff: number, bOff: number) {
  for (; d > 0; d--) {
    const prev = history[d - 1]
    const at = (k: number) => prev[k + d - 1]
    const k = x - y
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1))
    const px = at(down ? k + 1 : k - 1)
    const py = px - (down ? k + 1 : k - 1)
    const sx = down ? px : px + 1
    while (x > sx) out[aOff + --x] = bOff + --y
    x = px
    y = py
  }
  while (x > 0 && y > 0) out[aOff + --x] = bOff + --y
}

/** Linear fallback: after a mismatch, takes the nearest point where a few items agree again. */
function resync(a: Int32Array, b: Int32Array, out: Int32Array, aOff: number, bOff: number) {
  const agree = (i: number, j: number) => {
    for (let k = 0; k < 4; k++) {
      if (i + k >= a.length || j + k >= b.length) return k > 0 && i + k >= a.length && j + k >= b.length
      if (a[i + k] !== b[j + k]) return false
    }
    return true
  }
  let i = 0, j = 0
  outer: while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out[aOff + i++] = bOff + j++
      continue
    }
    for (let s = 1; s <= WINDOW; s++)
      for (let da = 0; da <= s; da++)
        if (agree(i + da, j + s - da)) {
          i += da
          j += s - da
          continue outer
        }
    i += WINDOW / 2
    j += WINDOW / 2
  }
}

export const selector = (f: Frame) => (f.type.startsWith('CREATE') ? '' : (f.input?.slice(0, 10) ?? f.selector ?? '').toLowerCase())

function intern() {
  const ids = new Map<string, number>()
  return (s: string) => ids.get(s) ?? (ids.set(s, ids.size), ids.size - 1)
}

/** Matches the child frames of two matched frames. */
function pairFrames(a: Frame[], b: Frame[]): [Frame, Frame][] {
  const id = intern()
  const key = (f: Frame) => id(`${f.type}|${f.codeAddress}|${selector(f)}`)
  const exact = match(Int32Array.from(a, key), Int32Array.from(b, key))
  const out: [Frame, Frame][] = []
  let j = 0
  // Between exact partners, pair in order what is still recognisably the same call: the same
  // function on another deployment, or another function of the same contract.
  const alike = (x: Frame, y: Frame) =>
    x.type.startsWith('CREATE') === y.type.startsWith('CREATE') && (selector(x) === selector(y) || x.codeAddress === y.codeAddress)
  const fill = (from: number, to: number, end: number) => {
    for (let i = from; i < to; i++) {
      for (let n = j; n < end && n < j + 8; n++) {
        if (!alike(a[i], b[n])) continue
        out.push([a[i], b[n]])
        j = n + 1
        break
      }
    }
  }
  let last = 0
  for (let i = 0; i < a.length; i++) {
    if (exact[i] < 0) continue
    fill(last, i, exact[i])
    out.push([a[i], b[exact[i]]])
    j = exact[i] + 1
    last = i + 1
  }
  fill(last, a.length, b.length)
  return out
}

interface Side {
  run: Analysis
  own: number[][]
  children: Frame[][]
  /** Frames entered by each call step. */
  entered: Map<number, Frame>
  /** Values GAS pushed: they differ with any change of gas limit and mean nothing by themselves. */
  gas: Set<string>
}

function side(run: Analysis): Side {
  const own: number[][] = run.frames.map(() => [])
  const gas = new Set<string>()
  for (let i = 0; i < run.steps.length; i++) {
    own[run.frameOf[i]].push(i)
    if (run.steps[i].op === 'GAS' && run.steps[i + 1]) gas.add(run.steps[i + 1].stack.at(-1)!)
  }
  const children: Frame[][] = run.frames.map(() => [])
  const entered = new Map<number, Frame>()
  for (const f of run.frames) {
    if (f.parent < 0) continue
    children[f.parent].push(f)
    entered.set(f.callStep, f)
  }
  return { run, own, children, entered, gas }
}

/** A jump target that moved may need a wider PUSH, which is not another instruction. */
const plain = (op: string) => (op.startsWith('PUSH') && op !== 'PUSH0' ? 'PUSH' : op)

/** Which stack entries of an instruction matter when the bytecode differs: jump targets always do. */
const OPERANDS: Record<string, number[]> = {
  SLOAD: [0], SSTORE: [0, 1], TLOAD: [0], TSTORE: [0, 1], JUMPI: [1], CALL: [1, 2], CALLCODE: [1, 2], DELEGATECALL: [1], STATICCALL: [1],
  LOG1: [2], LOG2: [2, 3], LOG3: [2, 3, 4], LOG4: [2, 3, 4, 5], ADD: [0, 1], SUB: [0, 1], MUL: [0, 1], DIV: [0, 1], SDIV: [0, 1], MOD: [0, 1], EXP: [0, 1],
}

function valuesDiffer(x: Step, y: Step, A: Side, B: Side, byOpcode: boolean): boolean {
  const differ = (k: number) => {
    const p = x.stack[x.stack.length - 1 - k], q = y.stack[y.stack.length - 1 - k]
    return p !== q && !(A.gas.has(p) && B.gas.has(q))
  }
  if (byOpcode) return OPERANDS[x.op]?.some(differ) ?? false
  if (x.stack.length !== y.stack.length) return true
  for (let k = 0; k < x.stack.length; k++) if (differ(k)) return true
  return false
}

export function align(a: Analysis, b: Analysis): Alignment {
  const A = side(a), B = side(b)
  const size = a.steps.length + b.steps.length
  const rowA = new Int32Array(size), rowB = new Int32Array(size), kind = new Uint8Array(size)
  const frames: FramePair[] = []
  const opcode = intern()
  let n = 0
  let codeDiffers = false

  const emit = (i: number, j: number, k: number) => {
    rowA[n] = i
    rowB[n] = j
    kind[n++] = k
  }
  /** A frame only one run has: all of it, callees included. */
  const lone = (S: Side, f: Frame, depth: number, isA: boolean) => {
    const walk = (x: Frame, d: number) => {
      frames.push({ a: isA ? x.id : -1, b: isA ? -1 : x.id, depth: d, row: n + x.start - f.start })
      for (const c of S.children[x.id]) walk(c, d + 1)
    }
    walk(f, depth)
    for (let i = f.start; i <= f.end; i++) isA ? emit(i, -1, ONLY_A) : emit(-1, i, ONLY_B)
  }

  const pair = (fa: Frame, fb: Frame, depth: number) => {
    frames.push({ a: fa.id, b: fb.id, depth, row: n })
    const x = A.own[fa.id], y = B.own[fb.id]
    const at = new Map<number, string>()
    for (const i of x) at.set(a.steps[i].pc, a.steps[i].op)
    const byOpcode = y.some((j) => (at.get(b.steps[j].pc) ?? b.steps[j].op) !== b.steps[j].op)
    codeDiffers ||= byOpcode
    const key = (s: Step) => (byOpcode ? opcode(plain(s.op)) : s.pc * 256 + (opcode(s.op) & 255))
    const ka = Int32Array.from(x, (i) => key(a.steps[i])), kb = Int32Array.from(y, (j) => key(b.steps[j]))

    const children = pairFrames(A.children[fa.id], B.children[fb.id])
    const partner = new Map(children.map(([c, d]) => [c.id, d]))
    const matched = new Set(children.map(([, d]) => d.id))
    // The calls of matched frames are fixed points; the steps between them are matched on their own.
    const to = new Int32Array(x.length).fill(-1)
    let i0 = 0, j0 = 0, i = 0, j = 0
    for (const [c, d] of children) {
      while (i < x.length && x[i] < c.callStep) i++
      while (j < y.length && y[j] < d.callStep) j++
      match(ka.subarray(i0, i), kb.subarray(j0, j), to, i0, j0)
      to[i] = j
      i0 = i + 1
      j0 = j + 1
    }
    match(ka.subarray(i0), kb.subarray(j0), to, i0, j0)

    const after = (S: Side, i: number, isA: boolean) => {
      const c = S.entered.get(i)
      if (c && !(isA ? partner.has(c.id) : matched.has(c.id))) lone(S, c, depth + 1, isA)
    }
    let q = 0
    for (let p = 0; p < x.length; p++) {
      const r = to[p]
      if (r < 0) {
        emit(x[p], -1, ONLY_A)
        after(A, x[p], true)
        continue
      }
      for (; q < r; q++) {
        emit(-1, y[q], ONLY_B)
        after(B, y[q], false)
      }
      q = r + 1
      const s = a.steps[x[p]], t = b.steps[y[r]]
      emit(x[p], y[r], plain(s.op) !== plain(t.op) || valuesDiffer(s, t, A, B, byOpcode) ? VALUE : SAME)
      after(A, x[p], true)
      after(B, y[r], false)
      const c = A.entered.get(x[p])
      const d = c && partner.get(c.id)
      if (c && d) pair(c, d, depth + 1)
    }
    for (; q < y.length; q++) {
      emit(-1, y[q], ONLY_B)
      after(B, y[q], false)
    }
  }

  if (a.steps.length && b.steps.length) pair(a.frames[0], b.frames[0], 0)
  else {
    if (a.steps.length) lone(A, a.frames[0], 0, true)
    if (b.steps.length) lone(B, b.frames[0], 0, false)
  }

  let split = -1, value = -1
  const changes: number[] = []
  for (let r = 0; r < n; r++) {
    const k = kind[r], before = r ? kind[r - 1] : SAME
    if (k >= ONLY_A && split < 0) split = r
    if (k === VALUE && value < 0) value = r
    if (k !== SAME && (before === SAME || (k >= ONLY_A && before < ONLY_A))) changes.push(r)
  }
  return { a: rowA.slice(0, n), b: rowB.slice(0, n), kind: kind.slice(0, n), frames, split, value, changes, codeDiffers }
}

/** Gas a frame spent, callees included, excluding the transaction's intrinsic cost. */
export const frameGas = (r: Analysis, f: Frame) => (r.steps.length ? r.used[f.end] - (f.start ? r.used[f.start - 1] : 0) : 0)

export interface Write { address: Hex | null; slot: Hex; value: Hex; transient: boolean }
/** The last value each slot was left with. Writes of reverted frames did not happen. */
export function writes({ steps, frames, frameOf }: Analysis): Map<string, Write> {
  const out = new Map<string, Write>()
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    // A write that ran out of gas or hit a static context did not happen either.
    if ((s.op !== 'SSTORE' && s.op !== 'TSTORE') || s.stack.length < 2 || s.error || frames[frameOf[i]].rolledBack) continue
    const slot = pad32(s.stack[s.stack.length - 1]), transient = s.op === 'TSTORE'
    out.set(`${s.storageAddress}|${slot}|${transient}`, { address: s.storageAddress, slot, value: pad32(s.stack[s.stack.length - 2]), transient })
  }
  return out
}

export interface WriteDiff { a?: Write; b?: Write }
export function diffWrites(a: Analysis, b: Analysis): WriteDiff[] {
  const x = writes(a), y = writes(b)
  return [...new Set([...x.keys(), ...y.keys()])].map((k) => ({ a: x.get(k), b: y.get(k) })).filter((d) => d.a?.value !== d.b?.value)
}

export interface Log { address: Hex | null; topics: Hex[]; /** Absent when memory was not recorded. */ data?: Hex }
export function events({ steps, frames, frameOf }: Analysis, hasMemory: boolean): Log[] {
  return steps.flatMap((s, i) => {
    const topics = /^LOG([0-4])$/.exec(s.op)?.[1]
    if (topics === undefined || s.error || frames[frameOf[i]].rolledBack) return []
    return [{ address: s.storageAddress, topics: Array.from({ length: Number(topics) }, (_, k) => pad32(s.stack[s.stack.length - 3 - k])), data: hasMemory ? memSlice(s, top(s), top(s, 1)) : undefined }]
  })
}

/** Both event lists merged in order; an entry with one side only was not emitted by the other. */
export function diffEvents(a: Log[], b: Log[]): { a?: Log; b?: Log }[] {
  const id = intern()
  // Without memory on one side there is no data to compare.
  const bare = [...a, ...b].some((l) => l.data === undefined)
  const key = (l: Log) => id(`${l.address}|${l.topics.join()}|${bare ? '' : l.data}`)
  const to = match(Int32Array.from(a, key), Int32Array.from(b, key))
  const out: { a?: Log; b?: Log }[] = []
  let j = 0
  a.forEach((l, i) => {
    if (to[i] < 0) return out.push({ a: l })
    while (j < to[i]) out.push({ b: b[j++] })
    out.push({ a: l, b: b[j++] })
  })
  while (j < b.length) out.push({ b: b[j++] })
  return out
}
