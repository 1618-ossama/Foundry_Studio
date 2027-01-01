import { describe, expect, it } from 'vitest'
import { diffLines, folded } from './diff'

const show = (a: string, b: string) => diffLines(a, b).map((l) => `${l.sign}${l.text}@${l.line}`).join(' ')
describe('a diff of lines', () => {
  it('keeps what is in both, in order', () => {
    expect(show('a\nb\nc\nd', 'a\nx\nc\nd\ne')).toBe(' a@1 -b@2 +x@2  c@3  d@4 +e@5')
    expect(show('a\nb', 'a\nb')).toBe(' a@1  b@2')
    expect(show('a', 'b')).toBe('-a@1 +b@1')
    expect(show('x\na\ny\nb', 'a\nb')).toBe('-x@1  a@1 -y@3  b@2')
    // Every line of both is there, whatever they are.
    for (let n = 0; n < 200; n++) {
      const text = (k: number) => Array.from({ length: (n * k) % 9 }, (_, i) => 'abc'[(i * n * k + i * i) % 3]).join('\n')
      const [a, b] = [text(3), text(7)], d = diffLines(a, b)
      expect([d.filter((l) => l.sign !== '+').map((l) => l.text).join('\n'), d.filter((l) => l.sign !== '-').map((l) => l.text).join('\n')]).toEqual([a, b])
    }
  })
  it('does not compare endless texts line by line', () => {
    const many = (c: string) => Array.from({ length: 5000 }, (_, i) => `${c}${i}`).join('\n')
    expect(diffLines(many('a'), many('b'))).toHaveLength(10_000)
  })
  it('folds what is the same', () => {
    const text = Array.from({ length: 30 }, (_, i) => `l${i}`)
    const f = folded(diffLines(text.join('\n'), text.map((l, i) => (i === 15 ? 'new' : l)).join('\n')), 2)
    expect(f.map((x) => (typeof x === 'number' ? x : x.sign + x.text))).toEqual([13, ' l13', ' l14', '-l15', '+new', ' l16', ' l17', 12])
    expect(folded(diffLines('a\nb\nc\nd', 'a\nb\nc\nx'), 2).map((x) => (typeof x === 'number' ? x : x.text))).toEqual(['a', 'b', 'c', 'd', 'x'])
  })
})
