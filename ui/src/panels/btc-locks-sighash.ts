// The bytes a Bitcoin signature covers, for SegWit (BIP-143) and Taproot (BIP-341) inputs, and the tree of
// scripts a Taproot key commits to. Pure: nothing here talks to a node.
import { schnorr, secp256k1 } from '@noble/curves/secp256k1'
import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex, concatBytes, hexToBytes, numberToBytesBE } from '@noble/curves/abstract/utils'

export interface TxIn { /** As shown, which is the reverse of the order in the transaction. */ txid: string; vout: number; sequence: number; witness?: Uint8Array[] }
export interface TxOut { sats: number; script: Uint8Array }
export interface Spend { version: number; inputs: TxIn[]; outputs: TxOut[]; locktime: number }

const le = (n: number, size: number) => { let v = BigInt(n); return Uint8Array.from({ length: size }, () => { const b = Number(v & 0xffn); v >>= 8n; return b }) }
const varint = (n: number) => (n < 0xfd ? Uint8Array.of(n) : n <= 0xffff ? concatBytes(Uint8Array.of(0xfd), le(n, 2)) : concatBytes(Uint8Array.of(0xfe), le(n, 4)))
/** Bytes with their length in front. */
export const sized = (b: Uint8Array) => concatBytes(varint(b.length), b)
const outpoint = (i: TxIn) => concatBytes(hexToBytes(i.txid).reverse(), le(i.vout, 4))
const output = (o: TxOut) => concatBytes(le(o.sats, 8), sized(o.script))
const all = (parts: Uint8Array[]) => concatBytes(...parts)
export const sha256d = (b: Uint8Array) => sha256(sha256(b))

export function serialize(t: Spend, witness = true): Uint8Array {
  const has = witness && t.inputs.some((i) => i.witness?.length)
  return all([
    le(t.version, 4), has ? Uint8Array.of(0, 1) : new Uint8Array(),
    varint(t.inputs.length), ...t.inputs.map((i) => concatBytes(outpoint(i), Uint8Array.of(0), le(i.sequence, 4))),
    varint(t.outputs.length), ...t.outputs.map(output),
    ...(has ? t.inputs.map((i) => all([varint(i.witness?.length ?? 0), ...(i.witness ?? []).map(sized)])) : []),
    le(t.locktime, 4),
  ])
}

/** BIP-143 with SIGHASH_ALL, the only type used here. */
export function segwitSighash(t: Spend, index: number, scriptCode: Uint8Array, sats: number): Uint8Array {
  const own = t.inputs[index]
  return sha256d(all([
    le(t.version, 4), sha256d(all(t.inputs.map(outpoint))), sha256d(all(t.inputs.map((i) => le(i.sequence, 4)))),
    outpoint(own), sized(scriptCode), le(sats, 8), le(own.sequence, 4),
    sha256d(all(t.outputs.map(output))), le(t.locktime, 4), le(1, 4),
  ]))
}

const tagged = (tag: string, ...parts: Uint8Array[]) => schnorr.utils.taggedHash(tag, ...parts)

/** BIP-341. `spent` are the coins of all inputs, in order. `leaf` is the hash of the script, for a script path. No annex. */
export function taprootSighash(t: Spend, index: number, spent: TxOut[], hashType = 0, leaf?: Uint8Array): Uint8Array {
  const own = t.inputs[index], anyone = (hashType & 0x80) !== 0, outputs = hashType === 0 ? 1 : hashType & 3
  const none = new Uint8Array()
  return tagged(
    'TapSighash', Uint8Array.of(0, hashType), le(t.version, 4), le(t.locktime, 4),
    anyone ? none : all([sha256(all(t.inputs.map(outpoint))), sha256(all(spent.map((o) => le(o.sats, 8)))), sha256(all(spent.map((o) => sized(o.script)))), sha256(all(t.inputs.map((i) => le(i.sequence, 4))))]),
    outputs === 1 ? sha256(all(t.outputs.map(output))) : none,
    Uint8Array.of(leaf ? 2 : 0),
    anyone ? all([outpoint(own), le(spent[index].sats, 8), sized(spent[index].script), le(own.sequence, 4)]) : le(index, 4),
    outputs === 3 ? sha256(output(t.outputs[index])) : none,
    leaf ? all([leaf, Uint8Array.of(0), le(0xffffffff, 4)]) : none,
  )
}

export const TAPSCRIPT = 0xc0
export const leafHash = (script: Uint8Array, version = TAPSCRIPT) => tagged('TapLeaf', Uint8Array.of(version), sized(script))
/** The two below a branch are put in order, so a proof need not say which was left. */
export const branchHash = (a: Uint8Array, b: Uint8Array) => (bytesToHex(a) < bytesToHex(b) ? tagged('TapBranch', a, b) : tagged('TapBranch', b, a))

/** The key that goes into the coin: the internal key, moved by a hash of itself and of the scripts. */
export function tweak(internal: Uint8Array, root?: Uint8Array) {
  const t = tagged('TapTweak', internal, root ?? new Uint8Array())
  const point = schnorr.utils.lift_x(BigInt(`0x${bytesToHex(internal)}`)).add(secp256k1.ProjectivePoint.BASE.multiply(BigInt(`0x${bytesToHex(t)}`))).toAffine()
  return { tweak: t, output: numberToBytesBE(point.x, 32), parity: Number(point.y & 1n) }
}
/** The private key that signs for the output key, for a spend without any script. */
export function tweakedKey(secret: Uint8Array, root?: Uint8Array): Uint8Array {
  const n = secp256k1.CURVE.n, full = secp256k1.getPublicKey(secret, true)
  const d = BigInt(`0x${bytesToHex(secret)}`), even = full[0] === 2 ? d : n - d
  return numberToBytesBE((even + BigInt(`0x${bytesToHex(tweak(full.slice(1), root).tweak)}`)) % n, 32)
}
/** What a script path shows to prove that its script was committed to: `path` are the hashes beside it, lowest first. */
export const controlBlock = (internal: Uint8Array, parity: number, path: Uint8Array[], version = TAPSCRIPT) => all([Uint8Array.of(version | parity), internal, ...path])
