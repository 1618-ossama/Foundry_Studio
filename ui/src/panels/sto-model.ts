import type { Hex } from 'viem'
import { parseArg } from '../lib/abi'
import { pad32 } from '../lib/evm'
import { arraySlot, extract, formatStored, mappingPreimage, mappingSlot } from '../lib/storage'
import type { StorageLayout, StorageType } from '../types'

/** One labelled span of bytes in a slot. `offset` counts from the low-order end. */
export interface Cell { slot: bigint; offset: number; bytes: number; label: string; type: StorageType; how: string }

export const slotHex = (slot: bigint): Hex => pad32(`0x${slot.toString(16)}`)
export const shortSlot = (slot: bigint) => {
  const h = slot.toString(16)
  return slot < 100_000n ? slot.toString() : `0x${h.slice(0, 6)}…${h.slice(-4)}`
}

/** Expands a variable into the byte spans it occupies, following struct members and fixed arrays. */
export function flatten(layout: StorageLayout, typeId: string, slot: bigint, offset: number, label: string, how: string): Cell[] {
  const type = layout.types![typeId]
  if (type.encoding === 'inplace' && type.members) return type.members.flatMap((m) => flatten(layout, m.type, slot + BigInt(m.slot), m.offset, `${label}.${m.label}`, `${how}, member ${m.label} at +${m.slot}`))
  if (type.encoding === 'inplace' && type.base) {
    const length = Number(/\[(\d+)\]$/.exec(type.label)?.[1] ?? 0)
    const size = Number(layout.types![type.base].numberOfBytes)
    return Array.from({ length: Math.min(length, 64) }, (_, i) => {
      const at = size >= 32 ? { slot: slot + BigInt(i * Math.ceil(size / 32)), offset: 0 } : { slot: slot + BigInt(Math.floor(i / Math.floor(32 / size))), offset: (i % Math.floor(32 / size)) * size }
      return flatten(layout, type.base!, at.slot, at.offset, `${label}[${i}]`, `${how}, fixed array item ${i}`)
    }).flat()
  }
  return [{ slot, offset, bytes: Math.min(32, Number(type.numberOfBytes)), label, type, how }]
}

export const declared = (layout: StorageLayout): Cell[] =>
  layout.storage.flatMap((v) => flatten(layout, v.type, BigInt(v.slot), v.offset, v.label, `Declared position: slot ${v.slot}`))

export const bySlot = (cells: Cell[]) => {
  const m = new Map<bigint, Cell[]>()
  for (const c of cells) m.set(c.slot, [...(m.get(c.slot) ?? []), c])
  return [...m]
}

export const rawOf = (word: Hex, c: Cell): Hex => extract(word, c.offset, c.bytes)
export function decoded(word: Hex, c: Cell, name: (address: string) => string | undefined): string {
  const raw = rawOf(word, c)
  if (c.type.encoding === 'mapping') return 'mapping (look up a key below)'
  if (c.type.label === 'address' || c.type.label.startsWith('contract ') || c.type.label === 'address payable') {
    const n = name(raw)
    return n ? `${n} (${raw})` : raw
  }
  try {
    return formatStored(raw, c.type)
  } catch {
    return `${raw} (not a valid ${c.type.label})`
  }
}

export interface Hop { key: string; keyType: string; preimage: Hex; slot: bigint }
export const abiType = (label: string) => (label.startsWith('contract ') ? 'address' : label.startsWith('enum ') ? 'uint8' : label === 'address payable' ? 'address' : label)

/** Follows nested mappings, one key per level. */
export function lookup(layout: StorageLayout, typeId: string, slot: bigint, keys: string[]): { hops: Hop[]; valueType: string } {
  const hops: Hop[] = []
  let type = layout.types![typeId]
  let id = typeId
  for (let i = 0; type.encoding === 'mapping'; i++) {
    const keyType = layout.types![type.key!].label
    // A string key is taken exactly as typed: spaces are part of it, and it may be empty.
    const string = keyType === 'string'
    const text = string ? keys[i] ?? '' : keys[i]?.trim() ?? ''
    if (!string && !text) throw new Error(keyType === 'bytes' ? 'Enter a bytes key as hex (0x for an empty one)' : `Enter a ${keyType} key`)
    const solidity = abiType(keyType)
    const key = string ? text : parseArg({ type: solidity, name: 'key' }, text)
    const preimage = mappingPreimage(key, solidity, slot)
    const next = mappingSlot(key, solidity, slot)
    slot = BigInt(next)
    hops.push({ key: string ? JSON.stringify(text) : text, keyType, preimage, slot })
    id = type.value!
    type = layout.types![id]
  }
  return { hops, valueType: id }
}

export function item(layout: StorageLayout, typeId: string, slot: bigint, index: number, label: string): Cell[] {
  const base = layout.types![layout.types![typeId].base!]
  const at = arraySlot(slot, BigInt(index), Number(base.numberOfBytes))
  return flatten(layout, layout.types![typeId].base!, at.slot, at.offset, `${label}[${index}]`, `keccak256(slot ${shortSlot(slot)}) + item ${index}`)
}
