import { expect, test } from 'vitest'
import { buildText } from './build-state'

const at = new Date(2026, 11, 28, 12, 3, 40).getTime()

test('only a build that succeeded is said to have no errors', () => {
  expect(buildText(false, { state: 'ok', at, ms: 1440 }, 0)).toEqual({ state: 'ok', short: 'Built 12:03', title: 'No errors', text: 'Built at 12:03 in 1.4 s.' })
  const others = [
    buildText(true, { state: 'ok', at, ms: 1 }, 0),
    buildText(false, { state: 'never' }, 0),
    buildText(false, { state: 'errors', at, ms: 1 }, 1),
    buildText(false, { state: 'failed', at, message: '`forge` was not found.' }, 0),
  ]
  expect(others.map((o) => o.short)).toEqual(['Building…', 'Not built yet', '1 error', 'Build failed'])
  for (const o of others) expect(`${o.short} ${o.title} ${o.text}`).not.toMatch(/[Nn]o (errors|problems)|Built \d/)
})

test('a build that could not run says why, and errors are counted', () => {
  expect(buildText(false, { state: 'failed', at, message: '`forge` was not found.' }, 0).text).toBe('`forge` was not found.')
  expect(buildText(false, { state: 'errors', at, ms: 1 }, 2)).toMatchObject({ short: '2 errors', text: 'The build at 12:03 failed.' })
})
