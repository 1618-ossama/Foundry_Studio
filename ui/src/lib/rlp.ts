// RLP, and the bytes of a signed Ethereum transaction. Written out rather than taken from a library,
// because the lessons show every byte.
import { bytesToHex, hexToBytes, keccak256, type Hex } from 'viem'

export type Item = Uint8Array | Item[]

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

/** Big-endian without leading zeros; zero is the empty string. */
export function int(n: bigint | number | string): Uint8Array {
  const v = BigInt(n)
  if (v === 0n) return new Uint8Array()
  const h = v.toString(16)
  return hexToBytes(`0x${h.length % 2 ? '0' : ''}${h}`)
}
export const toInt = (b: Uint8Array) => (b.length ? BigInt(bytesToHex(b)) : 0n)

/** The bytes in front of a string or list of the given length. `base` is 0x80 or 0xc0. */
export function header(base: 0x80 | 0xc0, length: number): Uint8Array {
  if (length <= 55) return Uint8Array.of(base + length)
  const n = int(length)
  return Uint8Array.of(base + 55 + n.length, ...n)
}

export function encode(item: Item): Uint8Array {
  if (item instanceof Uint8Array) return item.length === 1 && item[0] < 0x80 ? item : concat([header(0x80, item.length), item])
  const body = concat(item.map(encode))
  return concat([header(0xc0, body.length), body])
}

/** Reads one item at `at`. Refuses what `encode` would never write. */
function read(b: Uint8Array, at: number): [Item, number] {
  const short = () => new Error('RLP ends before the item does')
  if (at >= b.length) throw short()
  const first = b[at]
  if (first < 0x80) return [b.slice(at, at + 1), at + 1]
  const base = first < 0xc0 ? 0x80 : 0xc0
  let start = at + 1
  let length = first - base
  if (length > 55) {
    const width = length - 55
    if (start + width > b.length) throw short()
    if (b[start] === 0) throw new Error('RLP length has a leading zero')
    length = Number(toInt(b.slice(start, start + width)))
    start += width
    if (length <= 55) throw new Error('RLP length is written in the long form without need')
  }
  const end = start + length
  if (end > b.length) throw short()
  if (base === 0x80) {
    if (length === 1 && b[start] < 0x80) throw new Error('A single small byte must stand alone in RLP')
    return [b.slice(start, end), end]
  }
  const list: Item[] = []
  const body = b.subarray(0, end)
  for (let i = start; i < end; ) {
    const [item, next] = read(body, i)
    list.push(item)
    i = next
  }
  return [list, end]
}

export function decode(b: Uint8Array): Item {
  const [item, end] = read(b, 0)
  if (end !== b.length) throw new Error('RLP has bytes after the item')
  return item
}

/** A transaction as `eth_getTransactionByHash` returns it. */
export interface NodeTx {
  type: Hex; hash: Hex; from: Hex; to: Hex | null; nonce: Hex; gas: Hex; value: Hex; input: Hex
  chainId?: Hex; gasPrice?: Hex; maxFeePerGas?: Hex; maxPriorityFeePerGas?: Hex; maxFeePerBlobGas?: Hex
  accessList?: { address: Hex; storageKeys: Hex[] }[]
  blobVersionedHashes?: Hex[]
  authorizationList?: { chainId: Hex; address: Hex; nonce: Hex; yParity: Hex; r: Hex; s: Hex }[]
  v: Hex; yParity?: Hex; r: Hex; s: Hex
}

export interface TxField { name: string; value: string; item: Item; /** Part of the signature. */ signature?: boolean }

export const TX_TYPES = [
  { byte: 'c0 to fe', type: 0, name: 'Legacy', adds: 'No type byte. The first byte is the header of the list.' },
  { byte: '01', type: 1, name: 'Access list (EIP-2930)', adds: 'A list of addresses and storage slots the transaction will use.' },
  { byte: '02', type: 2, name: 'Dynamic fee (EIP-1559)', adds: 'A maximum fee and a priority fee in place of one gas price.' },
  { byte: '03', type: 3, name: 'Blob (EIP-4844)', adds: 'A maximum blob gas price and the hashes of the blobs.' },
  { byte: '04', type: 4, name: 'Set code (EIP-7702)', adds: 'Signed permissions that let an account run the code of a contract.' },
]

/** The fields in the order they are encoded. */
export function txFields(t: NodeTx): TxField[] {
  const type = Number(t.type)
  if (type > 4) throw new Error(`Transaction type ${type} is not one of the five that are explained here`)
  const num = (name: string, v: Hex | undefined, signature?: boolean): TxField => ({ name, value: String(BigInt(v ?? 0)), item: int(v ?? 0), signature })
  const bytes = (name: string, v: Hex | null): TxField => ({ name, value: v && v !== '0x' ? v : '(empty)', item: v ? hexToBytes(v) : new Uint8Array() })
  const gas = [num('gas limit', t.gas), bytes('to', t.to), num('value (wei)', t.value), bytes('data', t.input)]
  const access: TxField = { name: 'access list', value: t.accessList?.length ? JSON.stringify(t.accessList) : '(empty list)', item: (t.accessList ?? []).map((a) => [hexToBytes(a.address), a.storageKeys.map((k) => hexToBytes(k))]) }
  const fees = [num('max priority fee per gas', t.maxPriorityFeePerGas), num('max fee per gas', t.maxFeePerGas)]
  const sig = [num('r', t.r, true), num('s', t.s, true)]
  if (type === 0) return [num('nonce', t.nonce), num('gas price', t.gasPrice), ...gas, num('v', t.v, true), ...sig]
  const start = [num('chain id', t.chainId), num('nonce', t.nonce)]
  const parity = num('y parity', t.yParity ?? t.v, true)
  if (type === 1) return [...start, num('gas price', t.gasPrice), ...gas, access, parity, ...sig]
  const extra: TxField[] = []
  if (type === 3) extra.push(num('max fee per blob gas', t.maxFeePerBlobGas), { name: 'blob versioned hashes', value: (t.blobVersionedHashes ?? []).join(' '), item: (t.blobVersionedHashes ?? []).map((h) => hexToBytes(h)) })
  if (type === 4) extra.push({ name: 'authorization list', value: JSON.stringify(t.authorizationList ?? []), item: (t.authorizationList ?? []).map((a) => [int(a.chainId), hexToBytes(a.address), int(a.nonce), int(a.yParity), int(a.r), int(a.s)]) })
  return [...start, ...fees, ...gas, access, ...extra, parity, ...sig]
}

const typed = (type: number, list: Item[]) => bytesToHex(type ? concat([Uint8Array.of(type), encode(list)]) : encode(list))

export function encodeTx(t: NodeTx) {
  const fields = txFields(t)
  const type = Number(t.type)
  const raw = typed(type, fields.map((f) => f.item))
  const unsigned = fields.filter((f) => !f.signature).map((f) => f.item)
  // EIP-155: a legacy signature covers the chain id in the place of v, r and s.
  const v = BigInt(t.v)
  const eip155 = type === 0 && v >= 35n
  if (eip155) unsigned.push(int((v - 35n) / 2n), new Uint8Array(), new Uint8Array())
  return {
    fields, raw, hash: keccak256(raw), signingHash: keccak256(typed(type, unsigned)),
    yParity: type ? Number(t.yParity ?? t.v) : Number(eip155 ? (v - 35n) % 2n : v - 27n),
  }
}
