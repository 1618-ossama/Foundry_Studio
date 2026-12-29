import { describe, expect, it } from 'vitest'
import { declarationLine, explainArms, isSupport, leastCovered, nextOf, nextUncovered, partlyCovered, pct, ratios, type Arm, type FileCoverage } from './cov-model'

const f = (file: string, hits: number[]): FileCoverage => ({ file, lines: hits.map((h, i) => [i + 1, h]), functions: [] })

describe('coverage model', () => {
  it('totals and sorts by least covered', () => {
    const files = [f('src/A.sol', [1, 1]), f('src/B.sol', [0, 1])]
    expect(ratios(files).lines).toEqual({ hit: 3, total: 4 })
    expect(leastCovered(files)[0].file).toBe('src/B.sol')
    expect(pct({ hit: 1999, total: 2000 })).toBe('99.9%')
    expect(pct({ hit: 0, total: 0 })).toBe('n/a')
  })
  it('wraps to the first uncovered line', () => {
    const lines = f('x', [1, 0, 1, 0]).lines
    expect([nextUncovered(lines), nextUncovered(lines, 2), nextUncovered(lines, 4)]).toEqual([2, 4, 2])
  })
  it('recognises tests and scripts, and finds declarations', () => {
    expect(['test/A.sol', 'script/D.s.sol', 'src/A.sol'].map((x) => isSupport(x))).toEqual([true, true, false])
    expect(declarationLine('contract A {\n function f() {}\n}\ncontract B {\n function f() {}\n}', 'B.f')).toBe(5)
  })
  const two = (zero: number | null, one: number | null): Arm[] => [[1, 0, 0, zero], [1, 0, 1, one]]
  it('finds lines that ran but not every way', () => {
    const file: FileCoverage = { ...f('x', [1, 0, 3, 1]), arms: [[1, 0, 0, 0], [2, 1, 0, 0], [3, 2, 0, 2], [3, 2, 1, 1], [4, 3, 0, null]] }
    expect(partlyCovered(file)).toEqual([1, 4])
    expect([nextOf([1, 4]), nextOf([1, 4], 1), nextOf([1, 4], 4), nextOf([])]).toEqual([1, 4, 1, undefined])
  })
  it('says true or false only where the order of the arms is known', () => {
    const say = (zero: number, one: number, text: string) => explainArms(two(zero, one), 1, text)
    expect(say(0, 1, 'require(a > 1, "why?");')).toContain('never failed')
    expect(say(1, 0, 'require(a > 1);')).toContain('never passed')
    expect(say(0, 1, '} else if (a == 1) { // why?')).toBe('The condition of this if was never true.')
    expect(say(1, 0, 'if (a > 1) {')).toBe('The condition of this if was never false.')
    expect(say(0, 1, 'return a > 1 ? 1 : 2;')).toBe('The condition before ? was never false.')
    expect(say(1, 0, 'return a > 1 ? 1 : 2;')).toBe('The condition before ? was never true.')
    for (const text of ['try this.g() {', 'return a > 1', 'if (a) r = b ? 1 : 2;', '/* if */ x;']) {
      expect(say(0, 1, text), text).toBe('1 of 2 outcomes on this line never ran.')
    }
    expect(say(0, 1, 'require(')).toContain('never failed')
    expect(explainArms([[1, 0, 0, 0]], 1, 'if (a > 1) revert Big();')).toBe('The condition of this if was never true.')
    expect(explainArms([[1, 0, 0, 0]], 1, 'x = y;')).toContain('one outcome forge reports')
    expect(explainArms([...two(0, 1), [1, 1, 0, 0], [1, 1, 1, 1]], 1, 'x ? a : b')).toBe('2 of 4 outcomes on this line never ran.')
    expect(explainArms(two(null, null), 1, 'if (a) {')).toContain('never got as far')
    expect(explainArms(two(1, 1), 1, 'if (a) {')).toBeUndefined()
  })
})
