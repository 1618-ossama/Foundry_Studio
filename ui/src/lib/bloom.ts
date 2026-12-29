// The 2,048-bit log filter of receipts and block headers.
import { hexToBytes, keccak256, type Hex } from 'viem'

/** The three bit numbers of an address or topic: 11 bits of each of the first three byte pairs of its hash. */
export function bloomBits(entry: Hex): number[] {
  const h = hexToBytes(keccak256(entry))
  return [0, 2, 4].map((i) => ((h[i] << 8) | h[i + 1]) & 0x7ff)
}
/** Bit 0 is the lowest bit of the last byte. */
export const hasBit = (bloom: Uint8Array, bit: number) => (bloom[255 - (bit >> 3)] & (1 << (bit % 8))) !== 0
export const mightContain = (bloom: Uint8Array, entry: Hex) => bloomBits(entry).every((b) => hasBit(bloom, b))

export function bloomOf(logs: { address: Hex; topics: Hex[] }[]): Uint8Array {
  const out = new Uint8Array(256)
  for (const l of logs) for (const e of [l.address, ...l.topics]) for (const b of bloomBits(e)) out[255 - (b >> 3)] |= 1 << (b % 8)
  return out
}
export const bitsSet = (bloom: Uint8Array) => bloom.reduce((n, x) => n + x.toString(2).replace(/0/g, '').length, 0)
