import { keccak256, toHex } from 'viem'
import { expect, test } from 'vitest'
import type { Contract } from '../types'
import { addressIn, BEACON, delegates, fixedSlot, IMPLEMENTATION, layoutsOf, together } from './proxy'

const P = '0x00000000000000000000000000000000000000Aa', I = '0x00000000000000000000000000000000000000b1', J = '0x00000000000000000000000000000000000000b2', L = '0x00000000000000000000000000000000000000c1'
const of = (...labels: string[]) => ({ storageLayout: { storage: labels.map((label, slot) => ({ label, slot: String(slot), offset: 0, type: 't' })), types: {} } }) as unknown as Contract
const known: Record<string, Contract> = { [P.toLowerCase()]: of(), [I]: of('count'), [J]: of('owner'), [L]: of() }
const contract = (a: string) => known[a.toLowerCase()]
const names = (calls: Parameters<typeof layoutsOf>[1], a: `0x${string}` = P) => layoutsOf(a, calls, contract).map((l) => l.storage[0].label)

test('the fixed slots are what ERC-1967 says', () => {
  for (const [slot, name] of [[IMPLEMENTATION, 'implementation'], [BEACON, 'beacon']] as const) {
    expect(BigInt(slot)).toBe(BigInt(keccak256(toHex(`eip1967.proxy.${name}`))) - 1n)
    expect(fixedSlot(slot)).toBe(`${name} (ERC-1967)`)
  }
  const admin = toHex(BigInt(keccak256(toHex('eip1967.proxy.admin'))) - 1n)
  expect(fixedSlot(admin)).toBe('admin (ERC-1967)')
  expect(fixedSlot('0x0')).toBeUndefined()
})

test('storage is named by the code that worked on it', () => {
  expect(names([])).toEqual([])
  // A library worked on it, too, but declares nothing; what the other contract did to itself does not count.
  expect(names([{ storage: P.toLowerCase() as `0x${string}`, code: I }, { storage: P, code: L }, { storage: J, code: J }, { storage: P, code: I }])).toEqual(['count'])
  expect(names([{ storage: P, code: I }, { storage: P, code: J }])).toEqual(['count', 'owner'])
  expect(names([{ storage: P, code: I }], I)).toEqual(['count'])
  expect(layoutsOf(null, [{ storage: null, code: I }], contract)).toEqual([])
})

test('two names for one slot are both shown', () => {
  expect(together(['count', undefined, 'count'])).toBe('count')
  expect(together(['implementation', 'count'])).toBe('implementation or count')
  expect(together([undefined])).toBeUndefined()
})

test('an address in a word', () => {
  expect(addressIn(`0x${'0'.repeat(24)}${'ab'.repeat(20)}`)).toBe(`0x${'ab'.repeat(20)}`)
  expect(addressIn(`0x${'0'.repeat(64)}`)).toBeUndefined()
  expect(addressIn('0x0')).toBeUndefined()
  expect(addressIn(`0x${'1'.repeat(64)}`)).toBeUndefined()
})

test('code that can work for another contract', () => {
  expect(delegates('0x5f5ff4')).toBe(true)
  expect(delegates('0x60f400')).toBe(false) // pushed
  expect(delegates('0x0f4a')).toBe(false) // across two bytes
  expect(delegates('0x61f4f4f4')).toBe(true)
  expect(delegates('0x')).toBe(false)
  expect(delegates(undefined)).toBe(false)
})
