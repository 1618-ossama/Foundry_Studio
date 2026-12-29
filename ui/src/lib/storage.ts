import { concat, encodeAbiParameters, hexToString, keccak256, toHex, type Hex } from 'viem'
import type { StorageLayout, StorageType, StorageVar } from '../types'
import { pad32 } from './evm'

/** Reads a packed variable out of its slot. `offset` counts bytes from the low-order end. */
export function extract(word: Hex, offset: number, bytes: number): Hex {
  const h = pad32(word).slice(2)
  const end = 64 - offset * 2
  return `0x${h.slice(end - bytes * 2, end)}`
}

export function formatStored(raw: Hex, t: StorageType): string {
  const l = t.label
  if (l === 'bool') return BigInt(raw) ? 'true' : 'false'
  if (l.startsWith('int')) return BigInt.asIntN(Number(t.numberOfBytes) * 8, BigInt(raw)).toString()
  if (l.startsWith('uint') || l.startsWith('enum')) return BigInt(raw).toString()
  if (t.encoding === 'mapping') return 'mapping'
  if (t.encoding === 'dynamic_array') return `length ${BigInt(raw)}`
  if (t.encoding === 'bytes') return formatBytesSlot(raw, l === 'string')
  return raw
}

/** Short strings live in their slot (low byte = length*2); long ones store length*2+1 and live at keccak(slot). */
function formatBytesSlot(raw: Hex, text: boolean): string {
  const last = Number(BigInt(raw) & 0xffn)
  if (last & 1) return `${(BigInt(raw) - 1n) / 2n} bytes at keccak256(slot)`
  const data = `0x${pad32(raw).slice(2, 2 + last)}` as Hex
  return text ? JSON.stringify(hexToString(data)) : data
}

/** What Solidity hashes to find a mapping entry: a value key padded to a word, a `string` or `bytes` key as it is, then the slot. */
export function mappingPreimage(key: unknown, keyType: string, slot: bigint): Hex {
  if (keyType === 'string' || keyType === 'bytes') return concat([keyType === 'string' ? toHex(key as string) : (key as Hex), pad32(`0x${slot.toString(16)}`)])
  const type = keyType.startsWith('contract ') ? 'address' : keyType.startsWith('enum ') ? 'uint256' : keyType
  return encodeAbiParameters([{ type }, { type: 'uint256' }], [key, slot])
}
export const mappingSlot = (key: unknown, keyType: string, slot: bigint): Hex => keccak256(mappingPreimage(key, keyType, slot))

export const arraySlot = (slot: bigint, index: bigint, itemBytes: number): { slot: bigint; offset: number } => {
  const base = BigInt(keccak256(pad32(`0x${slot.toString(16)}`)))
  if (itemBytes >= 32) return { slot: base + index * BigInt(Math.ceil(itemBytes / 32)), offset: 0 }
  const per = BigInt(Math.floor(32 / itemBytes))
  return { slot: base + index / per, offset: Number(index % per) * itemBytes }
}

export interface SlotView { slot: bigint; vars: (StorageVar & { t: StorageType })[] }

export function slotsOf(layout: StorageLayout): SlotView[] {
  const m = new Map<string, SlotView>()
  for (const v of layout.storage) {
    if (!m.has(v.slot)) m.set(v.slot, { slot: BigInt(v.slot), vars: [] })
    m.get(v.slot)!.vars.push({ ...v, t: layout.types![v.type] })
  }
  return [...m.values()]
}

/** Best label for a raw slot: a declared variable, if the slot is one. */
export const labelSlot = (slot: Hex, layout?: StorageLayout | null): string | undefined => {
  const n = BigInt(slot)
  const hit = layout?.storage.filter((v) => BigInt(v.slot) === n)
  return hit?.length ? hit.map((v) => v.label).join(', ') : undefined
}
