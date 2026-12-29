import { describe, expect, it } from 'vitest'
import { jumped, MAX_PLACES, NOWHERE, step, type Place, type Places } from './editor-places'

const at = (path: string, line: number): Place => ({ path, line, column: 1 })

describe('places of the editor', () => {
  const a = at('a.sol', 1), b = at('b.sol', 40), c = at('a.sol', 200)
  const abc = jumped(jumped(NOWHERE, a, b), b, c)

  it('goes back and forward through jumps', () => {
    const one = step(abc, c, -1)!
    expect(one.to).toEqual(b)
    const two = step(one.places, b, -1)!
    expect(two.to).toEqual(a)
    expect(step(two.places, a, -1)).toBeNull()
    expect(step(two.places, a, 1)!.to).toEqual(b)
    expect(step(abc, c, 1)).toBeNull()
    expect(step(NOWHERE, a, -1)).toBeNull()
  })

  it('counts nearby places of one file as one, and keeps the latest', () => {
    const near = jumped(jumped(NOWHERE, a, b), at('b.sol', 45), at('b.sol', 50))
    expect(near.list).toEqual([a, at('b.sol', 50)])
    expect(step(abc, at('a.sol', 205), -1)!.places.list[2]).toEqual(at('a.sol', 205))
  })

  it('returns to the last place after the cursor was moved far away', () => {
    const away = at('a.sol', 500)
    const back = step(abc, away, -1)!
    expect(back.to).toEqual(c)
    expect(step(back.places, c, 1)!.to).toEqual(away)
  })

  it('means the last place when nothing is open', () => {
    expect(step(abc, null, -1)!.to).toEqual(c)
    expect(step(abc, null, 1)).toBeNull()
  })

  it('drops what was ahead after a new jump', () => {
    const back = step(abc, c, -1)!
    const d = at('d.sol', 1)
    expect(jumped(back.places, b, d).list).toEqual([a, b, d])
  })

  it('does not grow without limit', () => {
    let places: Places = NOWHERE
    for (let i = 0; i < 200; i++) places = jumped(places, null, at('a.sol', i * 100))
    expect(places.list).toHaveLength(MAX_PLACES)
    expect(places.list[places.at]).toEqual(at('a.sol', 19900))
  })
})
