import { keccak256, type Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { mappingSlot } from '../lib/storage'
import type { StorageLayout, StorageType } from '../types'
import { lookup } from './sto-model'

// Every expected slot here is what `cast index <type> <key> <slot>` printed.
const map = (key: string, value: string): StorageType => ({ encoding: 'mapping', label: 'mapping', numberOfBytes: '32', key, value })
const plain = (label: string): StorageType => ({ encoding: label === 'string' || label === 'bytes' ? 'bytes' : 'inplace', label, numberOfBytes: '32' })
const layout: StorageLayout = {
  storage: [],
  types: { string: plain('string'), bytes: plain('bytes'), uint: plain('uint256'), byName: map('string', 'uint'), byBlob: map('bytes', 'uint'), nested: map('string', 'byBlob') },
}

describe('mappings keyed by string or bytes', () => {
  const cases: [string, string, bigint, Hex][] = [
    ['string', 'alice', 0n, '0x064216b8d0874cf95a8b69358eb7aa0861242084c70e7c17ba9647580e7adf38'],
    ['string', '', 3n, '0xc2575a0e9e593c00f959f8c92f12db2869c3395a3b0502d05e2516446f71f85b'],
    ['string', 'a key longer than thirty-two bytes, to be sure', 5n, '0x486c98634eaeaa799f591658b89a91e67b51d6118ab60ef6a5b756c7b0796d8d'],
    ['string', ' héllo', 4n, '0xd6b0da830e1b80616aa84c94d9d459e1ad556f9cc181676d581496957ddedad0'],
    ['bytes', '0xdeadbeef', 1n, '0x5015302816248c6f75516fc7fd6ab611cf0df60f9d64427a5d5ab701ffbf57c7'],
    ['bytes', '0x', 2n, '0x405787fa12a823e0f2b7631cc41b3ba8828b3321ca811111fa75cd3aa3bb5ace'],
  ]
  it.each(cases)('%s key "%s" at slot %s', (type, key, slot, expected) => {
    expect(mappingSlot(key, type, slot)).toBe(expected)
    const { hops } = lookup(layout, type === 'string' ? 'byName' : 'byBlob', slot, [key])
    expect(hops[0].slot).toBe(BigInt(expected))
    expect(keccak256(hops[0].preimage)).toBe(expected)
  })
  // `cast index string` drops trailing spaces; Solidity does not. This is `cast keccak` of the raw bytes and slot 0.
  it('keeps a trailing space in the key', () => {
    expect(mappingSlot(' a ', 'string', 0n)).toBe('0x004ba84bbe22ef9f02ad8c1a51f5d53a17f3d16478e4db11b040d7e8258a474f')
  })
  it('follows nested mappings', () => {
    const { hops, valueType } = lookup(layout, 'nested', 7n, ['outer', '0x0102'])
    expect(hops.map((h) => h.slot)).toEqual([0xf29b971f53e18bc3e44adacb86496b9274ededa34dcd3fc55841ab7e48413ecan, 0x8b016656a1b3e0b435980191a28885fd93a78f35a54f7779094a2a304d2bdbf8n])
    expect(hops.map((h) => h.key)).toEqual(['"outer"', '0x0102'])
    expect(valueType).toBe('uint')
  })
  it('asks for a bytes key that was left out, and rejects one that is not hex', () => {
    expect(() => lookup(layout, 'byBlob', 0n, [''])).toThrow('0x for an empty one')
    expect(() => lookup(layout, 'byBlob', 0n, ['abc'])).toThrow('hex')
  })
})
