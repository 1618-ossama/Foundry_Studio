import { expect, test, vi } from 'vitest'

vi.mock('../backend', () => ({ trust: {}, confirmation: {} }))
const { mixed, sameLine } = await import('./Settings')

test('the tested release line and the one before it are known', () => {
  for (const v of ['1.11.0-v1.11.0 (abc 2026)', '1.11.3', '1.10.1-stable']) expect(sameLine(v, '1.11.0')).toBe(true)
  for (const v of ['1.9.0', '1.12.0', 'nightly']) expect(sameLine(v, '1.11.0')).toBe(false)
})

test('tools of different releases are noticed', () => {
  const tool = (name: string, version: string | null, path: string | null = '/x') => ({ name, path, version })
  expect(mixed([tool('forge', '1.10.1-v1.10.1 (abc 2026)'), tool('cast', '1.10.1-v1.10.1 (def 2026)')])).toBeUndefined()
  expect(mixed([tool('forge', '1.10.1'), tool('anvil', '0.3.0'), tool('cast', '1.10.1')])).toBe('forge, cast 1.10.1; anvil 0.3.0')
  expect(mixed([tool('forge', '1.10.1'), tool('anvil', null), tool('cast', null, null)])).toBeUndefined()
  expect(mixed([tool('forge', '1.10.1-stable'), tool('cast', '1.10.1-nightly')])).toBe('forge 1.10.1-stable; cast 1.10.1-nightly')
})
