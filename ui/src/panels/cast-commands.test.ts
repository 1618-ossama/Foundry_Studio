import { expect, it } from 'vitest'
import { hidden } from './cast-commands'

it('shows and copies no secret, however it is written', () => {
  const key = `0x${'ab'.repeat(32)}`
  expect(hidden(['send', '--private-key', key, '0x1'])).toBe('cast send --private-key ••• 0x1')
  expect(hidden(['send', `--private-key=${key}`])).toBe('cast send --private-key=•••')
  expect(hidden(['wallet', 'address', key])).toBe('cast wallet address •••')
  expect(hidden(['wallet', 'sign', '--mnemonic', 'one two three', 'hi'], '"$SECRET"')).toBe('cast wallet sign --mnemonic "$SECRET" hi')
  // The same shape elsewhere is a hash, and worth showing.
  expect(hidden(['tx', key])).toBe(`cast tx ${key}`)
})
