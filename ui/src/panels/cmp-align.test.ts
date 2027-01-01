import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import type { StructLog } from '../types'
import { align, diffEvents, diffWrites, events, frameGas, match, ONLY_A, ONLY_B, SAME, VALUE, writes } from './cmp-align'
import { analyse } from './dbg-trace'

const ROOT: Hex = '0x1111111111111111111111111111111111111111'
const CALLEE = '0x2222222222222222222222222222222222222222'
const OTHER = '0x3333333333333333333333333333333333333333'
const hex = (v: number | string) => (typeof v === 'string' ? v : `0x${v.toString(16)}`) as Hex

/** [pc, op, stack bottom first, depth] */
type S = [number, string, (number | string)[]?, number?]
const run = (steps: S[], extra: Partial<StructLog>[] = [], failed = false) => {
  const structLogs: StructLog[] = steps.map(([pc, op, stack = [], depth = 1], i) => ({ pc, op, stack: stack.map(hex), depth, gas: 1_000_000 - i * 3, gasCost: 3, memory: [], ...extra[i] }))
  return analyse({ gas: 21000 + structLogs.length * 3, failed, returnValue: '0x', structLogs }, { to: ROOT, input: '0x', value: 0n }, true)
}
const rows = (x: ReturnType<typeof align>) => Array.from(x.a, (a, r) => [a, x.b[r], x.kind[r]])

describe('match', () => {
  const m = (a: number[], b: number[]) => Array.from(match(Int32Array.from(a), Int32Array.from(b)))
  it('pairs a longest common subsequence', () => {
    expect(m([1, 2, 3], [1, 2, 3])).toEqual([0, 1, 2])
    expect(m([1, 2, 3, 4], [1, 9, 3, 4])).toEqual([0, -1, 2, 3])
    expect(m([1, 2, 5, 3], [1, 5, 6, 3])).toEqual([0, -1, 1, 3])
    expect(m([], [1])).toEqual([])
    expect(m([1], [])).toEqual([-1])
    expect(m([7, 8], [1, 2])).toEqual([-1, -1])
  })
  it('agrees with dynamic programming on random sequences', () => {
    let seed = 7
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let t = 0; t < 200; t++) {
      const a = Array.from({ length: next(30) }, () => next(4)), b = Array.from({ length: next(30) }, () => next(4))
      const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
      for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
      const got = m(a, b)
      let last = -1
      got.forEach((j, i) => {
        if (j < 0) return
        expect(j).toBeGreaterThan(last)
        expect(b[j]).toBe(a[i])
        last = j
      })
      expect(got.filter((j) => j >= 0).length).toBe(dp[0][0])
    }
  })
  it('falls back to local resynchronisation when the difference is too large for an exact diff', () => {
    // Every tenth item differs, 3000 of them: far more edits than the exact diff allows.
    const a = Array.from({ length: 30_000 }, (_, i) => i % 1000)
    const b = a.map((v, i) => (i % 10 === 5 ? 5000 : v))
    const got = m(a, b)
    expect(got.filter((j, i) => j === i).length).toBe(27_000)
  })
})

describe('align', () => {
  it('matches identical runs row for row', () => {
    const steps: S[] = [[0, 'PUSH1'], [2, 'PUSH1', [1]], [4, 'STOP', [1, 2]]]
    const x = align(run(steps), run(steps))
    expect(rows(x)).toEqual([[0, 0, SAME], [1, 1, SAME], [2, 2, SAME]])
    expect([x.split, x.value, x.changes, x.codeDiffers]).toEqual([-1, -1, [], false])
  })

  it('finds the first different value and then where the paths split', () => {
    const head = (arg: number): S[] => [[0, 'CALLDATALOAD', [0]], [1, 'JUMPI', [arg, 10]]]
    const x = align(run([...head(0), [2, 'PUSH1'], [4, 'REVERT', [0, 0]]]), run([...head(1), [10, 'JUMPDEST'], [11, 'STOP']]))
    expect(rows(x)).toEqual([[0, 0, SAME], [1, 1, VALUE], [2, -1, ONLY_A], [3, -1, ONLY_A], [-1, 2, ONLY_B], [-1, 3, ONLY_B]])
    expect([x.value, x.split, x.changes]).toEqual([1, 2, [1, 2]])
  })

  it('does not report gas left as a difference', () => {
    const steps = (gas: number): S[] => [[0, 'GAS'], [1, 'POP', [gas]], [2, 'STOP']]
    expect(align(run(steps(900)), run(steps(700))).value).toBe(-1)
    expect(align(run([[0, 'PUSH1'], [1, 'POP', [900]]]), run([[0, 'PUSH1'], [1, 'POP', [700]]])).value).toBe(1)
  })

  it('shows a longer loop as one block of extra steps', () => {
    const loop = (times: number): S[] => [[0, 'PUSH1'], ...Array.from({ length: times }, (): S[] => [[2, 'JUMPDEST'], [3, 'ADD', [1, 2]], [4, 'JUMPI', [1, 2]]]).flat(), [5, 'STOP']]
    const x = align(run(loop(3)), run(loop(5)))
    expect(x.split).toBe(10)
    expect(rows(x).slice(10)).toEqual([[-1, 10, ONLY_B], [-1, 11, ONLY_B], [-1, 12, ONLY_B], [-1, 13, ONLY_B], [-1, 14, ONLY_B], [-1, 15, ONLY_B], [10, 16, SAME]])
  })

  const CALL = (to: string, at: number): S => [at, 'STATICCALL', [0, 0, 0, 0, to, 1000]]
  const inner = (v: number): S[] => [[0, 'PUSH1', [], 2], [2, 'RETURN', [v, 0], 2]]

  it('matches call frames before steps, and lists calls only one run makes', () => {
    const one = run([[0, 'PUSH1'], CALL(CALLEE, 2), ...inner(1), [3, 'POP', [1]], CALL(OTHER, 4), ...inner(7), [5, 'STOP', [1]]])
    const two = run([[0, 'PUSH1'], CALL(OTHER, 4), ...inner(7), [5, 'STOP', [1]]])
    const x = align(one, two)
    // The call to OTHER pairs with the call to OTHER, although B makes it first.
    expect(x.frames.map((f) => [f.a, f.b, f.depth])).toEqual([[0, 0, 0], [1, -1, 1], [2, 1, 1]])
    expect(rows(x)).toEqual([
      [0, 0, SAME], [1, -1, ONLY_A], [2, -1, ONLY_A], [3, -1, ONLY_A], [4, -1, ONLY_A], [5, 1, SAME], [6, 2, SAME], [7, 3, SAME], [8, 4, SAME],
    ])
    expect(x.frames[1].row).toBe(2)
    expect(x.frames[2].row).toBe(6)
  })

  it('keeps a call to the same function on another deployment together', () => {
    const at = (to: string) => run([CALL(to, 0), ...inner(1), [1, 'STOP', [1]]])
    expect(align(at(CALLEE), at(OTHER)).frames.map((f) => [f.a, f.b])).toEqual([[0, 0], [1, 1]])
  })

  it('matches by opcode when the bytecode differs', () => {
    // B was recompiled with one more instruction in front, so every later pc and jump target moved.
    const one = run([[0, 'PUSH1'], [2, 'PUSH1', [10]], [4, 'JUMP', [1, 10]], [10, 'JUMPDEST', [1]], [11, 'SSTORE', [5, 0]], [12, 'STOP']])
    const two = run([[0, 'CALLVALUE'], [1, 'PUSH1', [0]], [3, 'PUSH2', [0, 11]], [5, 'JUMP', [0, 1, 11]], [11, 'JUMPDEST', [0, 1]], [12, 'SSTORE', [0, 6, 0]], [13, 'STOP', [0]]])
    const x = align(one, two)
    expect(x.codeDiffers).toBe(true)
    expect(rows(x).map((r) => r.slice(0, 2))).toEqual([[-1, 0], [0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6]])
    // Moved jump targets are not differences; the value stored is.
    expect(x.value).toBe(5)
    expect(x.kind[x.value]).toBe(VALUE)
  })

  it('copes with a run that executed nothing', () => {
    const x = align(run([]), run([[0, 'STOP']]))
    expect(rows(x)).toEqual([[-1, 0, ONLY_B]])
    expect(align(run([]), run([])).a.length).toBe(0)
  })

  it('stays fast on traces of 200,000 steps with many frames', () => {
    const big = (skip: number): S[] =>
      Array.from({ length: 2000 }, (_, k): S[] => [
        CALL(CALLEE, 0), ...Array.from({ length: k === skip ? 40 : 98 }, (_, n): S => [n, 'ADD', [k, n], 2]), [1, 'POP', [1]],
      ]).flat()
    const a = run(big(-1)), b = run(big(1000))
    expect(a.steps.length).toBe(200_000)
    const start = performance.now()
    const x = align(a, b)
    expect(performance.now() - start).toBeLessThan(import.meta.env.CI ? 15_000 : 3000)
    expect(x.frames.length).toBe(2001)
    expect(x.a.length).toBe(200_000)
    expect(x.kind.filter((k) => k === ONLY_A).length).toBe(58)
    expect(x.kind.filter((k) => k !== SAME).length).toBe(58)
  }, 30_000)

  it('stays fast on one frame whose loop differs on every iteration', () => {
    const loop = (extra: boolean): S[] => Array.from({ length: 20_000 }, (): S[] => [[0, 'JUMPDEST'], [1, 'ADD', [1, 2]], ...(extra ? [[2, 'DUP1', [1]] as S] : []), [3, 'MUL', [1, 2]], [4, 'SUB', [1, 2]], [5, 'JUMPI', [1, 0]]]).flat()
    const a = run(loop(false)), b = run(loop(true))
    const start = performance.now()
    const x = align(a, b)
    expect(performance.now() - start).toBeLessThan(import.meta.env.CI ? 15_000 : 3000)
    expect(x.kind.filter((k) => k === ONLY_B).length).toBe(20_000)
    expect(x.kind.filter((k) => k === ONLY_A).length).toBe(0)
  }, 30_000)
})

describe('effects', () => {
  const store = (slot: number, value: number, pc = 0, depth = 1): S => [pc, 'SSTORE', [value, slot], depth]
  const call: S = [1, 'CALL', [0, 0, 0, 0, 0, CALLEE, 1000]]

  it('counts the gas of a frame with its callees', () => {
    const r = run([[0, 'PUSH1'], [1, 'STATICCALL', [0, 0, 0, 0, CALLEE, 1000]], [0, 'PUSH1', [], 2], [2, 'STOP', [], 2], [2, 'STOP', [1]]], [{}, { gas: 999_997, gasCost: 400 }, { gas: 300 }, { gas: 297, gasCost: 0 }, { gas: 999_894 }])
    // The call costs 400 of which 300 went to the callee.
    expect(frameGas(r, r.frames[1])).toBe(3)
    expect(frameGas(r, r.frames[0])).toBe(3 + 100 + 3 + 3)
  })

  it('keeps the last write of each slot and drops those of reverted calls', () => {
    const r = run([store(1, 5), store(1, 6), call, store(2, 9, 0, 2), [1, 'REVERT', [0, 0], 2], [3, 'STOP', [0]]])
    expect([...writes(r).values()].map((w) => [BigInt(w.slot), BigInt(w.value)])).toEqual([[1n, 6n]])
    const d = diffWrites(r, run([store(1, 6), store(3, 1), [3, 'STOP']]))
    expect(d.map((w) => [w.a && BigInt(w.a.value), w.b && BigInt(w.b.value)])).toEqual([[undefined, 1n]])
  })

  it('merges the events of both runs', () => {
    const log = (topic: number): S => [0, 'LOG1', [topic, 0, 0]]
    const a = events(run([log(1), log(2), log(3)]), true), b = events(run([log(1), log(3), log(4)]), true)
    expect(diffEvents(a, b).map((d) => [d.a && BigInt(d.a.topics[0]), d.b && BigInt(d.b.topics[0])])).toEqual([[1n, 1n], [2n, undefined], [3n, 3n], [undefined, 4n]])
  })
})
