import { describe, expect, test } from 'vitest'
import { ambiguous, nameOf } from './names'

const A = '0x1111111111111111111111111111111111111111', B = '0x2222222222222222222222222222222222222222', C = '0xAbCdEf0000000000000000000000000000000003'

describe('names of addresses', () => {
  const labels = { [A]: { name: 'Impl' }, [B]: { name: 'Impl' }, [C.toLowerCase()]: { name: 'Proxy' } }
  test('a name that two addresses share comes with the address', () => {
    expect(nameOf(labels, A)).toBe('Impl 0x1111…1111')
    expect(nameOf(labels, B)).toBe('Impl 0x2222…2222')
  })
  test('a name of one address stands alone, however the address is written', () => {
    expect(nameOf(labels, C)).toBe('Proxy')
    expect(ambiguous(labels, C)).toBe(false)
  })
  test('an address without a name has none', () => expect(nameOf(labels, '0x4444444444444444444444444444444444444444')).toBeUndefined())
})
