// Calculations for the Bitcoin lessons: difficulty as Bitcoin Core adjusts it, the chance of section 11
// of the Bitcoin paper, and the transactions of a small payment channel (BIP-143).
import { secp256k1 } from '@noble/curves/secp256k1'
import { ripemd160 } from '@noble/hashes/ripemd160'
import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils'
import { bech32 } from '@scure/base'

// ---- Difficulty ----

/** Two weeks: what 2,016 blocks should take. */
export const TIMESPAN = 14 * 24 * 60 * 60
const LIMIT = (1n << 224n) - 1n // the easiest target of the main network

/** The 4 bytes in a block header, as the number they stand for. */
export function toTarget(bits: number): bigint {
  const size = bits >>> 24, word = BigInt(bits & 0x007fffff)
  return size <= 3 ? word >> BigInt(8 * (3 - size)) : word << BigInt(8 * (size - 3))
}
export function toBits(target: bigint): number {
  let size = Math.ceil(target.toString(2).length / 8)
  let word = Number(size <= 3 ? target << BigInt(8 * (3 - size)) : target >> BigInt(8 * (size - 3)))
  // The top bit would mean a negative number.
  if (word & 0x00800000) { word >>>= 8; size++ }
  return size * 0x1000000 + word
}
export const difficulty = (bits: number) => Number((toTarget(0x1d00ffff) * 100_000_000n) / toTarget(bits)) / 1e8
export const hexBits = (bits: number) => `0x${bits.toString(16).padStart(8, '0')}`
/** CalculateNextWorkRequired of Bitcoin Core: times of the first and last block of the period. */
export function retarget(bits: number, first: number, last: number) {
  const took = last - first
  const counted = Math.min(TIMESPAN * 4, Math.max(Math.floor(TIMESPAN / 4), took))
  const target = (toTarget(bits) * BigInt(counted)) / BigInt(TIMESPAN)
  return { took, counted, bits: toBits(target > LIMIT ? LIMIT : target) }
}

export interface Period { period: number; power: number; difficulty: number; minutes: number; days: number }
/** A model: every block takes exactly its average time. `power` is relative to the start. */
export function miners(change: number, at: number, periods: number): Period[] {
  let bits = 0x1c05a3f4
  const base = difficulty(bits)
  return Array.from({ length: periods }, (_, period) => {
    const power = period < at ? 1 : change, d = difficulty(bits) / base
    const interval = (600 * d) / power
    const row = { period, power, difficulty: d, minutes: interval / 60, days: (2016 * interval) / 86400 }
    bits = retarget(bits, 0, Math.round(2015 * interval)).bits
    return row
  })
}

// ---- Section 11 of the Bitcoin paper ----

/** The chance that an attacker with share `q` of the mining power ever catches up from `z` blocks behind. */
export function catchUp(q: number, z: number): number {
  const p = 1 - q, lambda = z * (q / p)
  let sum = 1, poisson = Math.exp(-lambda)
  for (let k = 0; k <= z; k++) {
    if (k) poisson *= lambda / k
    sum -= poisson * (1 - (q / p) ** (z - k))
  }
  return sum
}
export function blocksNeeded(q: number, limit: number): number {
  let z = 0
  while (z < 1000 && catchUp(q, z) >= limit) z++
  return z
}

// ---- Transactions ----

export interface In { txid: string; vout: number; sequence: number; witness: Uint8Array[] }
export interface Out { sats: number; script: Uint8Array }
export interface Draft { ins: In[]; outs: Out[] }

const le = (n: number | bigint, bytes: number) => Uint8Array.from({ length: bytes }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn))
const varint = (n: number) => (n < 0xfd ? le(n, 1) : concatBytes(le(0xfd, 1), le(n, 2)))
const counted = (b: Uint8Array) => concatBytes(varint(b.length), b)
const hash256 = (b: Uint8Array) => sha256(sha256(b))
const outpoint = (i: In) => concatBytes(hexToBytes(i.txid).reverse(), le(i.vout, 4))
const output = (o: Out) => concatBytes(le(o.sats, 8), counted(o.script))
const join = (parts: Uint8Array[]) => concatBytes(new Uint8Array(), ...parts)

/** Version 2, lock time 0. Without witnesses it is what the transaction id is taken from. */
export function serialize(t: Draft, witness = true, version = 2, locktime = 0): string {
  return bytesToHex(join([
    le(version, 4), ...(witness ? [Uint8Array.of(0, 1)] : []),
    varint(t.ins.length), ...t.ins.flatMap((i) => [outpoint(i), Uint8Array.of(0), le(i.sequence, 4)]),
    varint(t.outs.length), ...t.outs.map(output),
    ...(witness ? t.ins.flatMap((i) => [varint(i.witness.length), ...i.witness.map(counted)]) : []),
    le(locktime, 4),
  ]))
}
export const txid = (t: Draft) => bytesToHex(hash256(hexToBytes(serialize(t, false))).reverse())

/** What a SegWit signature for one input signs, with SIGHASH_ALL (BIP-143). */
export function sighash(t: Draft, n: number, scriptCode: Uint8Array, sats: number, version = 2, locktime = 0): Uint8Array {
  const i = t.ins[n]
  return hash256(join([
    le(version, 4), hash256(join(t.ins.map(outpoint))), hash256(join(t.ins.map((x) => le(x.sequence, 4)))),
    outpoint(i), counted(scriptCode), le(sats, 8), le(i.sequence, 4), hash256(join(t.outs.map(output))), le(locktime, 4), le(1, 4),
  ]))
}
/** DER, with the sighash type behind it. */
export const signature = (hash: Uint8Array, key: Uint8Array) => concatBytes(secp256k1.sign(hash, key).toDERRawBytes(), Uint8Array.of(1))
export const publicKey = (key: Uint8Array) => secp256k1.getPublicKey(key, true)
export const newKey = () => secp256k1.utils.randomPrivateKey()

// ---- The channel's two scripts ----

const push = (b: Uint8Array) => counted(b)
const OP = { IF: 0x63, ELSE: 0x67, ENDIF: 0x68, DROP: 0x75, CHECKSIG: 0xac, CHECKSIGVERIFY: 0xad, CHECKMULTISIG: 0xae, CSV: 0xb2, N: (n: number) => 0x50 + n }
const op = (...o: number[]) => Uint8Array.from(o)

export const bothSign = (a: Uint8Array, b: Uint8Array) => concatBytes(op(OP.N(2)), push(a), push(b), op(OP.N(2), OP.CHECKMULTISIG))
/**
 * The part of a commitment that belongs to the side that holds it. `owner` gets it after `delay` blocks
 * (1 to 16). `other` gets it at once, but only with the revocation key of this state as well.
 */
export const delayed = (revocation: Uint8Array, other: Uint8Array, delay: number, owner: Uint8Array) =>
  concatBytes(op(OP.IF), push(revocation), op(OP.CHECKSIGVERIFY), push(other), op(OP.ELSE, OP.N(delay), OP.CSV, OP.DROP), push(owner), op(OP.ENDIF, OP.CHECKSIG))
/** The locking script that names a script by its hash (P2WSH), and its address on this chain. */
export const p2wsh = (script: Uint8Array) => concatBytes(op(0, 32), sha256(script))
export const p2wshAddress = (script: Uint8Array) => bech32.encode('bcrt', [0, ...bech32.toWords(sha256(script))])
export const keyHash = (pub: Uint8Array) => ripemd160(sha256(pub))
