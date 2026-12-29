import { expect, test } from 'vitest'
import { append, drawn, KEPT } from './tail'

const many = (n: number, text = 'x') => Array.from({ length: n }, (_, i) => `${text}${i}`)

test('the last lines are kept, and the dropped ones counted', () => {
  expect(append(['a'], ['b'])).toEqual({ lines: ['a', 'b'], dropped: 0 })
  const r = append(many(KEPT), ['new'])
  expect([r.lines.length, r.lines[0], r.lines.at(-1), r.dropped]).toEqual([KEPT, 'x1', 'new', 1])
})

test('what is drawn says what it leaves out', () => {
  expect(drawn(['a', '', 'b'])).toBe('a\n\nb')
  expect(drawn(['a'], 1)).toBe('… 1 earlier line not shown\na')
  // Long lines: fewer of them.
  const long = drawn(many(1000, 'y'.repeat(2000)), 500)
  expect(long.length).toBeLessThan(201_000)
  expect(long).toMatch(/^… 1,4\d\d earlier lines not shown\ny/)
  expect(long.endsWith('y999')).toBe(true)
  expect(drawn([])).toBe('')
})
