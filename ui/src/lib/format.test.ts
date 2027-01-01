import { afterEach, describe, expect, it } from 'vitest'
import { clock, dateTime, endings, setZone, time } from './format'

afterEach(() => setZone(null))

it('names files by as much of their path as tells them apart', () => {
  const [a, b, c, d] = ['src/libraries/Errors.sol', 'src/irm/libraries/Errors.sol', 'src/pre/libraries/Errors.sol', 'src/Vault.sol']
  expect([...endings([a, b, c, d, d])].sort()).toEqual([[b, 'irm/libraries/Errors.sol'], [c, 'pre/libraries/Errors.sol'], [a, 'src/libraries/Errors.sol'], [d, 'Vault.sol']].sort())
  // One is the end of the other.
  expect([...endings(['A.sol', 'src/A.sol'])]).toEqual([['A.sol', 'A.sol'], ['src/A.sol', 'src/A.sol']])
  expect(endings([]).size).toBe(0)
})

describe('times', () => {
  // Differences that no zone has, so that the browser's own rules cannot pass for these.
  const change = Date.UTC(2026, 2, 1, 12)
  const zone = { first: 345, changes: [[change, -570]] as [number, number][] }

  it('adds the difference that holds at the moment', () => {
    setZone(zone)
    expect(dateTime(change - 1000)).toBe('01/03/2026, 17:44:59')
    expect(dateTime(change)).toBe('01/03/2026, 02:30:00')
    expect(clock(change)).toBe('02:30')
    expect(clock(change, true)).toBe('02:30:00')
    expect(time('0x0')).toBe('01/01/1970, 05:45:00')
  })

  it("uses the browser's own rules until the system's are known", () => {
    const at = new Date(2026, 11, 28, 12, 3, 40).getTime()
    expect(dateTime(at)).toBe('28/12/2026, 12:03:40')
  })
})
