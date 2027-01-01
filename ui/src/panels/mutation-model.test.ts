import { describe, expect, it } from 'vitest'
import { advice, byLine, change, functionAround, identity, scoreWithout, within } from './mutation-model'

describe('mutation model', () => {
  it('finds what a mutant changed, in whole operators', () => {
    expect(change('a > 10', 'a >= 10')).toEqual({ before: 'a ', from: '>', to: '>=', after: ' 10' })
    expect(change('total -= amount', 'total >>= amount')).toEqual({ before: 'total ', from: '-=', to: '>>=', after: ' amount' })
    expect(change('!ok', 'ok')).toEqual({ before: '', from: '!', to: '', after: 'ok' })
    expect(change('n = 7', '')).toEqual({ before: '', from: 'n = 7', to: '', after: '' })
    for (const [a, b] of [['aa', 'a'], ['x + x', 'x - x'], ['-a', 'a--'], ['a++', '++a']]) {
      const c = change(a, b)
      expect([c.before + c.from + c.after, c.before + c.to + c.after]).toEqual([a, b])
    }
  })
  it('suggests the test that is missing', () => {
    const of = (original: string, mutant: string) => advice({ original, mutant })
    expect(of('{ delete n; }', '{}')).toMatch(/whole function/)
    expect(of('require(msg.sender == owner, "no")', 'require(true, "no")')).toMatch(/expectRevert/)
    expect(of('require(a > b)', 'require(false)')).toMatch(/gets past/)
    expect(of('a > 10', 'a >= 10')).toMatch(/boundary/)
    expect(of('n = 7', 'n = 0x0')).toMatch(/never checked/)
    expect(of('totalDeposits -= amount', '0')).toMatch(/never checked/)
    expect(of('a += b', 'a ^= b')).toMatch(/other numbers/)
    expect(of('delete n', '')).toMatch(/cleared/)
  })
  it('counts for some of the lines alone', () => {
    const s = (line: number) => ({ file: 'a', line, column: 1, original: 'x', mutant: 'y' })
    const all = { survivors: [s(2), s(9)], lines: [{ file: 'a', line: 2, caught: 3, survived: 1 }, { file: 'a', line: 9, caught: 0, survived: 1 }], summary: { total: 6, killed: 3, survived: 2, invalid: 1, skipped: 0, timed_out: 0, mutation_score: 60, duration_secs: 4 } }
    const part = (from: number, to: number) => within(all, (l) => l >= from && l <= to)
    expect(part(1, 5)).toMatchObject({ survivors: [s(2)], summary: { total: 4, killed: 3, survived: 1, invalid: 0, mutation_score: 75, duration_secs: 4 } })
    expect(part(10, 12)).toMatchObject({ survivors: [], lines: [], summary: { total: 0 } })
    expect(within({ ...all, lines: null }, () => true)).toBeUndefined()
  })
  it('groups by line in source order', () => {
    const s = (line: number, mutant: string) => ({ file: 'a', line, column: 1, original: 'x', mutant })
    expect(byLine([s(9, 'a'), s(2, 'b'), s(9, 'c')]).map((g) => [g.line, g.survivors.length])).toEqual([[2, 1], [9, 2]])
  })

  const SOURCE = `contract A {
    uint256 n = 1 + 2;

    function f(uint256 a) external { // not the end: }
        string memory s = "}";
        if (a > 1) {
            n = a;
        }
        n = a;
    }

    function g(uint256 a) external {
        n = a;
    }
}`
  const at = (line: number, column: number) => ({ file: 'A.sol', line, column, original: 'n = a', mutant: 'n = 0' })
  it('finds the function around a line', () => {
    expect(functionAround(SOURCE, 7)).toEqual({ start: 4, end: 10 })
    expect(functionAround(SOURCE, 4)).toEqual({ start: 4, end: 10 })
    expect(functionAround(SOURCE, 13)).toEqual({ start: 12, end: 14 })
    expect(functionAround(SOURCE, 2)).toEqual({ start: 2, end: 2 })
    expect(functionAround(SOURCE, 11)).toEqual({ start: 11, end: 11 })
    expect(functionAround('interface I {\n  function f() external;\n  uint x;\n}', 3)).toEqual({ start: 3, end: 3 })
  })
  it('a mark holds when the function moves, and not when it changes', () => {
    const mark = identity(SOURCE, at(9, 9))
    expect(identity(`// a line above\n${SOURCE}`, at(10, 9))).toBe(mark)
    expect(identity(SOURCE.replaceAll('    n = a', '      n = a').replaceAll('    }', '      }'), at(9, 11))).toBe(mark)
    expect(identity(SOURCE.replace('n = a;\n    }\n}', 'n = a + 1;\n    }\n}'), at(9, 9))).toBe(mark) // the other function
    expect(identity(SOURCE.replace('a > 1', 'a > 2'), at(9, 9))).not.toBe(mark)
    // The same change elsewhere is another matter.
    expect(identity(SOURCE, at(7, 13))).not.toBe(mark)
    expect(identity(SOURCE, at(13, 9))).not.toBe(mark)
    expect(identity(SOURCE, { ...at(9, 9), mutant: '' })).not.toBe(mark)
  })
  it('leaves marked changes out of the score', () => {
    expect(scoreWithout({ killed: 8, survived: 2, mutation_score: 80 }, 0)).toBe(80)
    expect(scoreWithout({ killed: 8, survived: 2, mutation_score: 80 }, 1)).toBeCloseTo(88.89, 1)
    expect(scoreWithout({ killed: 8, survived: 2, mutation_score: 80 }, 2)).toBe(100)
    expect(scoreWithout({ killed: 0, survived: 2, mutation_score: 0 }, 1)).toBe(0)
    expect(scoreWithout({ killed: 0, survived: 2, mutation_score: 0 }, 2)).toBe(100)
  })
})
