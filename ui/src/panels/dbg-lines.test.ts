import { describe, expect, it } from 'vitest'
import { assemble } from '../lib/evm'
import type { Contract } from '../types'
import { codeLine, linesOf, statements, stepLine, stopAt, type Lines } from './dbg-lines'
import type { Analysis } from './dbg-trace'

const words = (source: string) => statements(source).map((s) => [s.line, source.slice(s.start, s.end).replace(/\s+/g, ' '), ...(s.head ? ['head'] : [])])

describe('statements', () => {
  it('end at semicolons and braces, and declarations are no lines that run', () => {
    expect(words(`contract A is B { // {
  uint256 public n = 7;
  function f(uint a)
    external only(a) returns (uint) {
    n = a; /* ; { */ n++;
    return "};\\"" == s ? 1 : 2;
  }
}`)).toEqual([
      [1, 'contract A is B {', 'head'], [2, 'uint256 public n = 7;'], [3, 'function f(uint a) external only(a) returns (uint) {', 'head'],
      [5, 'n = a;'], [5, 'n++;'], [6, 'return "};\\"" == s ? 1 : 2;'],
    ])
  })
  it('separate a condition from what depends on it, with and without braces', () => {
    expect(words('function f() { if (a(b))\n return;\n else x();\n for (uint i; i < 3; i++)\n s += i;\n while (c) { d(); } }').slice(1))
      .toEqual([[1, 'if (a(b))'], [2, 'return;'], [3, 'else'], [3, 'x();'], [4, 'for (uint i; i < 3; i++)'], [5, 's += i;'], [6, 'while (c)'], [6, 'd();']])
  })
  it('keep a call with its options and named arguments together', () => {
    expect(words('function f() { (bool ok,) = a.call{value: 1, gas: 2}(\n b\n ); g({x: 1,\n y: 2}); }').slice(1)).toEqual([[1, '(bool ok,) = a.call{value: 1, gas: 2}( b );'], [3, 'g({x: 1, y: 2});']])
  })
  it('are lines in assembly', () => {
    expect(words('function f() { assembly { let x := 1\n if x { y := add(x,\n 2) }\n function g(a) -> b { b := a }\n } z(); }').slice(1))
      .toEqual([[1, 'assembly {'], [1, 'let x := 1'], [2, 'if x {'], [2, 'y := add(x, 2) '], [4, 'function g(a) -> b {', 'head'], [4, 'b := a '], [5, 'z();']])
  })
  it('know their function, but for modifiers and constructors, which run as part of another', () => {
    const fn = (s: string) => statements(s).filter((x) => !x.head).map((x) => x.fn)
    expect(fn('contract A { uint n = 1; constructor() { a(); } modifier m() { b(); _; c(); } function f() m { d(); { e(); } } function g() { h(); } }')).toEqual([0, 0, 0, -1, 0, 1, 1, 2])
  })
})

/** One instruction: its opcode, the source it is compiled from ('' for none), and how it jumps. */
type Op = [op: string, text?: string, jump?: 'i' | 'o']
const A = 'src/A.sol', L = 'lib/L.sol'
/** A contract whose instructions map to the first place of each text, in either file. */
function contract(files: Record<string, string>, ops: Op[]): Contract {
  const paths = Object.keys(files)
  const map = ops.map(([, text, jump = '-']) => {
    const file = text ? paths.findIndex((p) => files[p].includes(text)) : -1
    if (text && file < 0) throw new Error(`no ${text}`)
    return `${text ? files[paths[file]].indexOf(text) : 0}:${text?.length ?? 0}:${file}:${jump}`
  })
  return { name: 'A', source: A, abi: [], bytecode: '0x', deployedBytecode: assemble(ops.map(([op]) => op).join('\n')), sourceMap: map.join(';'), immutables: null }
}
/** Runs instructions by their number. A step is [frame, instruction, steps left out before it]. */
function lines(files: Record<string, string>, code: Op[][], frames: { code: number; parent: number }[], ran: [number, number, number?][]) {
  const contracts = code.map((ops) => contract(files, ops))
  const steps = ran.map(([f, n, gap]) => ({ pc: n, op: code[frames[f].code][n][0], gap }))
  const starts = frames.map((_, f) => ran.findIndex((r) => r[0] === f))
  const run = {
    steps, frameOf: Int32Array.from(ran, (r) => r[0]),
    frames: frames.map((f, id) => ({ id, parent: f.parent, start: starts[id], partial: ran.some((r) => r[0] === id && r[2]) })),
  } as unknown as Analysis
  const paths = Object.keys(files)
  const found = linesOf(run, (f) => contracts[frames[f].code], (_, n) => ({ path: paths[n], text: files[paths[n]], own: paths[n] !== L }))
  return { run, found }
}
const shown = (l: Lines, all = false) => { const s = all ? l.all : l.own; return [...s.stops].map((n) => `${n}@${l.places[s.at[n]].line}`) }
const one = (source: string, ops: Op[], ran = ops.map((_, n) => n)) => lines({ [A]: source }, [ops], [{ code: 0, parent: -1 }], ran.map((n) => [0, n]))

const CALLS = `contract A {
  function f() {
    a = g(1);
    b = 2;
  }
  function g(uint x) {
    c = x;
    return x;
  }
}`
// f calls g and goes on. One byte for each instruction, so that a pc is its number.
const F: Op[] = [
  ['JUMPDEST', 'contract A'], ['CALLER', 'a = g(1)'], ['JUMP', 'g(1)', 'i'], ['JUMPDEST', 'g(1)'], ['SSTORE', 'a = g(1)'], ['ADDRESS', 'b = 2'], ['SSTORE', 'b = 2'], ['STOP', 'function f'],
  ['JUMPDEST', 'function g'], ['DUP1', 'x;'], ['SSTORE', 'c = x'], ['DUP1', 'return x'], ['SWAP1', 'return x'], ['POP', 'function g'], ['JUMP', 'function g', 'o'],
]
const THROUGH = [0, 1, 2, 8, 9, 10, 11, 12, 13, 14, 3, 4, 5, 6, 7]

describe('stops', () => {
  it('are at each line once, and not again where a call returns into one', () => {
    expect(shown(one(CALLS, F, THROUGH).found)).toEqual(['1@3', '4@7', '6@8', '12@4'])
  })

  it('step over, into and out, both ways, and from between two lines', () => {
    const { run, found: { own } } = one(CALLS, F, THROUGH)
    const go = (i: number, how: 'over' | 'into' | 'out', dir: 1 | -1) => stepLine(own, run, i, how, dir)
    expect([go(0, 'over', 1), go(1, 'over', 1), go(1, 'into', 1), go(4, 'over', 1), go(6, 'over', 1)]).toEqual([1, 12, 4, 6, 12])
    // Out leads to the line that called, in its middle; from there the next line is the next one.
    expect(go(4, 'out', 1)).toBe(10)
    expect([go(10, 'over', 1), go(10, 'over', -1)]).toEqual([12, 1])
    expect([go(12, 'over', -1), go(12, 'into', -1), go(6, 'out', -1), go(6, 'over', -1)]).toEqual([1, 6, 1, 4])
    expect([go(12, 'over', 1), go(12, 'out', 1), go(1, 'over', -1)]).toEqual([-1, -1, -1])
    // From the end of the run, where the function has already returned.
    expect(go(14, 'over', -1)).toBe(12)
  })

  it('come back to a line only after a jump back', () => {
    const source = 'contract A {\n function f() {\n for (;i < 3; i++) {\n s += i;\n }\n t();\n } }'
    const loop: Op[] = [['LT', 'i < 3'], ['ISZERO', 'i < 3'], ['JUMPI', source.slice(source.indexOf('for'), source.indexOf(' t()'))], ['SLOAD', 's += i'], ['SSTORE', 's += i'], ['ADD', 'i++'], ['JUMP', 'for (;i < 3; i++)'], ['JUMPDEST', 'contract A'], ['CALL', 't()']]
    expect(shown(one(source, loop, [0, 1, 2, 3, 4, 5, 6, 0, 1, 2, 3, 4, 5, 6, 0, 1, 2, 7, 8]).found)).toEqual(['0@3', '3@4', '7@3', '10@4', '14@3', '18@6'])
    // On one line, a loop is one stop.
    const short = 'contract A {\n function f() {\n for (;i < 3; i++) s += i;\n t();\n } }'
    expect(shown(one(short, loop.map(([op, text]) => [op, text!.startsWith('for') ? 'for' : text] as Op), [0, 1, 2, 3, 4, 5, 6, 0, 1, 2, 7, 8]).found)).toEqual(['0@3', '11@4'])
  })

  it('are not made by instructions the optimizer moved to another line', () => {
    const source = 'contract A {\n function f() {\n a = x;\n b = y;\n } }'
    const mixed: Op[] = [['PUSH0', 'b = y'], ['SLOAD', 'a = x'], ['SSTORE', 'a = x'], ['DUP1', 'b = y'], ['SWAP1', 'a = x'], ['SLOAD', 'b = y'], ['SSTORE', 'b = y']]
    expect(shown(one(source, mixed).found)).toEqual(['1@3', '3@4'])
  })

  it('are not made by the end of another function that was merged with this one', () => {
    const source = 'contract A {\n function f() {\n a = x - 1;\n }\n function g() {\n return n * 2;\n } }'
    const merged: Op[] = [['PUSH0', 'x - 1'], ['JUMP', 'x - 1', 'i'], ['JUMPDEST', 'x - 1'], ['SSTORE', 'a = x - 1'], ['STOP', 'function f'], ['JUMPDEST'], ['SUB'], ['JUMPDEST', 'n * 2'], ['SWAP2', 'return n * 2'], ['POP', 'function g'], ['JUMP', 'function g', 'o']]
    expect(shown(one(source, merged, [0, 1, 5, 6, 7, 8, 9, 10, 2, 3, 4]).found)).toEqual(['0@3'])
  })

  it('follow a function that the optimizer has put inside another', () => {
    const inlined: Op[] = [['CALLER', 'a = g(1)'], ['SSTORE', 'c = x'], ['MLOAD', 'return x'], ['SSTORE', 'a = g(1)'], ['SSTORE', 'b = 2']]
    const { run, found } = one(CALLS, inlined)
    expect(shown(found)).toEqual(['0@3', '1@7', '2@8', '4@4'])
    expect(stepLine(found.own, run, 0, 'over', 1)).toBe(4)
    expect(stepLine(found.own, run, 1, 'out', 1)).toBe(3)
  })

  it('go through modifiers and constructors on the level of the function', () => {
    const source = 'contract A {\n uint n = 1;\n modifier m() {\n check();\n _;\n locked = 0;\n }\n function f() m {\n a = 1;\n } }'
    const plain: Op[] = [['SLOAD', 'check()'], ['SSTORE', 'a = 1'], ['SSTORE', 'locked = 0'], ['STOP', 'function f']]
    const a = one(source, plain)
    expect(shown(a.found)).toEqual(['0@4', '1@9', '2@6'])
    expect([stepLine(a.found.own, a.run, 0, 'over', 1), stepLine(a.found.own, a.run, 1, 'over', 1)]).toEqual([1, 2])
    // Compiled via IR, the body is a function that the modifier calls.
    const ir: Op[] = [['SLOAD', 'check()'], ['PUSH0', '_;'], ['JUMP', '_;', 'i'], ['JUMPDEST', '_;'], ['SSTORE', 'locked = 0'], ['STOP', 'function f'], ['JUMPDEST', 'function f'], ['SSTORE', 'a = 1'], ['JUMP', 'function f', 'o']]
    const b = one(source, ir, [0, 1, 2, 6, 7, 8, 3, 4, 5])
    expect(shown(b.found)).toEqual(['0@4', '1@5', '4@9', '7@6'])
    expect(stepLine(b.found.own, b.run, 1, 'over', 1)).toBe(4)
  })

  it('leave out libraries unless asked, and find breakpoints in them', () => {
    const files = { [A]: 'contract A {\n function f() {\n a = L.g(1);\n b = 2;\n } }', [L]: 'library L {\n function g(uint x) {\n return x / 2;\n } }' }
    const code: Op[] = [['PUSH0', 'L.g(1)'], ['JUMP', 'L.g(1)', 'i'], ['JUMPDEST', 'L.g(1)'], ['SSTORE', 'a = L.g(1)'], ['SSTORE', 'b = 2'], ['STOP', 'function f'], ['JUMPDEST', 'function g'], ['DIV', 'x / 2'], ['JUMP', 'function g', 'o']]
    const { found } = lines(files, [code], [{ code: 0, parent: -1 }], [0, 1, 6, 7, 8, 2, 3, 4, 5].map((n) => [0, n]))
    expect(shown(found)).toEqual(['0@3', '7@4'])
    expect(shown(found, true)).toEqual(['0@3', '3@3', '7@4'])
    const inLibrary = new Set([found.places.findIndex((p) => p.path === L)])
    expect([stopAt(found.all, 0, inLibrary, 1), stopAt(found.all, 8, inLibrary, -1), stopAt(found.all, 3, inLibrary, 1)]).toEqual([3, 3, -1])
  })

  it('count a contract that is called as deeper, also behind a proxy', () => {
    const proxy: Op[] = [['CALLDATACOPY', 'fallback'], ['DELEGATECALL', 'x.delegatecall(d)'], ['RETURN', 'x.delegatecall(d)']]
    const source = 'contract P {\n fallback() {\n x.delegatecall(d);\n }\n function f() {\n c = 1;\n } }'
    const { run, found } = lines({ [A]: source }, [proxy, [['SSTORE', 'c = 1'], ['STOP', 'function f']]], [{ code: 0, parent: -1 }, { code: 1, parent: 0 }], [[0, 0], [0, 1], [1, 0], [1, 1], [0, 2]])
    expect(shown(found)).toEqual(['1@3', '2@6'])
    expect([stepLine(found.own, run, 1, 'into', 1), stepLine(found.own, run, 1, 'over', 1), stepLine(found.own, run, 2, 'out', 1), stepLine(found.own, run, 4, 'over', -1)]).toEqual([2, -1, 4, 1])
  })

  it('are not made up where steps are missing', () => {
    // What is left: the call that led to the end, and the end, in the middle of `c = x`.
    const { run, found } = lines({ [A]: CALLS }, [[['CALL', 'a = g(1)'], ['SSTORE', 'b = 2']], F], [{ code: 0, parent: -1 }, { code: 1, parent: 0 }], [[0, 0, 40], [1, 10, 900], [1, 11], [1, 12], [1, 13], [1, 14], [1, 5], [1, 6], [0, 1]])
    // The function returned to one that was entered in the part left out, and is not deeper than it.
    expect(shown(found)).toEqual(['2@8', '8@4'])
    expect(found.places[found.own.at[1]].line).toBe(7)
    expect(stepLine(found.own, run, 1, 'out', 1)).toBe(6)
    expect(stepLine(found.own, run, 6, 'out', 1)).toBe(8)
  })

  it('give a breakpoint the next line with code', () => {
    const { found } = one(CALLS, F, THROUGH)
    expect([2, 3, 5, 8, 9].map((n) => codeLine(found, A, n))).toEqual([3, 3, 7, 8, undefined])
  })

  it('are found quickly in 300,000 steps', () => {
    const source = 'contract A {\n function f() {\n while (n > 0) {\n n--;\n }\n done = 1;\n } }'
    const loop: Op[] = [['LT', 'n > 0'], ['JUMPI', 'n > 0'], ['SSTORE', 'n--'], ['JUMP', 'n--'], ['SSTORE', 'done = 1']]
    const ran = [...Array.from({ length: 300_000 }, (_, i) => i % 4), 0, 1, 4]
    const began = performance.now()
    const { run, found } = one(source, loop, ran)
    expect(found.own.stops.length).toBe(150_002)
    for (let i = 0, n = 0; n < 1000; n++) i = stepLine(found.own, run, i, 'over', 1)
    expect(stopAt(found.all, 0, new Set([found.places.findIndex((p) => p.line === 6)]), 1)).toBe(300_002)
    // Ten times what it takes, for a busy machine, and more for GitHub's slow ones.
    expect(performance.now() - began).toBeLessThan(import.meta.env.CI ? 15_000 : 3000)
  }, 30_000)
})
