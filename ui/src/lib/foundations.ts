// What Bitcoin and Ethereum have in common: hashes, keys, seed phrases, Merkle trees, chained blocks.
// Everything is computed for real, by the libraries viem uses too; keys here are for learning only.
import { invert, mod } from '@noble/curves/abstract/modular'
import { schnorr, secp256k1 } from '@noble/curves/secp256k1'
import { hmac } from '@noble/hashes/hmac'
import { sha512 } from '@noble/hashes/sha2'
import { bech32, bech32m, createBase58check } from '@scure/base'
import { HDKey } from '@scure/bip32'
import { entropyToMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english'
import { concat, hexToBytes, keccak256, numberToHex, ripemd160, sha256, stringToBytes, toHex, type Hex } from 'viem'
import { publicKeyToAddress } from 'viem/accounts'

// Hashes

export const sha256d = (data: Uint8Array | Hex): Hex => sha256(sha256(data))
export const hash160 = (data: Uint8Array | Hex): Hex => ripemd160(sha256(data))
export const HASHES = {
  sha256: { title: 'SHA-256', use: 'Bitcoin, twice in a row', f: (d: Uint8Array): Hex => sha256(d) },
  keccak256: { title: 'Keccak-256', use: 'Ethereum', f: (d: Uint8Array): Hex => keccak256(d) },
  hash160: { title: 'HASH160', use: 'Bitcoin addresses: RIPEMD-160 of SHA-256', f: (d: Uint8Array): Hex => hash160(d) },
}
export type HashName = keyof typeof HASHES

export const bits = (h: Hex) => [...hexToBytes(h)].map((b) => b.toString(2).padStart(8, '0')).join('')
export const differing = (a: Hex, b: Hex) => { const y = bits(b); return [...bits(a)].filter((x, i) => x !== y[i]).length }
export const zeroBits = (h: Hex) => { const n = bits(h).indexOf('1'); return n < 0 ? (h.length - 2) * 4 : n }

/** Tries `count` nonces from `from` on. Whoever calls it leaves room for the page between rounds. */
export function search(data: string, zeros: number, from: number, count: number): { nonce: number; hash: Hex } | null {
  for (let nonce = from; nonce < from + count; nonce++) {
    const hash = sha256d(stringToBytes(`${data}${nonce}`))
    if (zeroBits(hash) >= zeros) return { nonce, hash }
  }
  return null
}

// Keys and signatures

const N = secp256k1.CURVE.n
const word = (n: bigint) => numberToHex(n, { size: 32 })
/** The digest both schemes sign here. Real wallets put more in front of a message than this. */
export const digestOf = (message: string) => sha256(stringToBytes(message))

export function parseKey(text: string): Hex {
  const t = text.trim()
  let n: bigint
  try {
    n = BigInt(t)
  } catch {
    throw new Error('A private key is a whole number, in decimal or as 0x…')
  }
  if (n < 1n || n >= N) throw new Error('A private key is at least 1 and smaller than the order of the curve.')
  return word(n)
}

export interface Identity { key: Hex; compressed: Hex; x: Hex; y: Hex; ethereum: Hex; legacy: string; segwit: string; taproot: string }
export function identity(key: Hex): Identity {
  const full = toHex(secp256k1.getPublicKey(key.slice(2), false)), compressed = toHex(secp256k1.getPublicKey(key.slice(2), true))
  const hash = hexToBytes(hash160(compressed))
  // BIP-341: the key is tweaked by a hash of itself, which commits to there being no script.
  const inner = schnorr.getPublicKey(key.slice(2)), tweak = BigInt(toHex(schnorr.utils.taggedHash('TapTweak', inner)))
  const output = schnorr.utils.lift_x(BigInt(toHex(inner))).add(secp256k1.ProjectivePoint.BASE.multiply(tweak)).toAffine().x
  return {
    key, compressed, x: `0x${full.slice(4, 68)}`, y: `0x${full.slice(68)}`,
    ethereum: publicKeyToAddress(full),
    legacy: createBase58check((d) => hexToBytes(sha256(d))).encode(new Uint8Array([0, ...hash])),
    segwit: bech32.encode('bc', [0, ...bech32.toWords(hash)]),
    taproot: bech32m.encode('bc', [1, ...bech32m.toWords(hexToBytes(word(output)))]),
  }
}

export interface Signature { r: Hex; s: Hex; recovery: number }
export function signEcdsa(message: string, key: Hex): Signature {
  const s = secp256k1.sign(digestOf(message).slice(2), key.slice(2))
  return { r: word(s.r), s: word(s.s), recovery: s.recovery }
}
const compact = (s: Signature) => concat([s.r, s.s]).slice(2)
export const verifyEcdsa = (message: string, s: Signature, publicKey: Hex) => secp256k1.verify(compact(s), digestOf(message).slice(2), publicKey.slice(2), { lowS: false })
/** The address that a signature belongs to, as `ecrecover` finds it, or null. */
export function recover(message: string, s: Signature): Hex | null {
  try {
    const point = secp256k1.Signature.fromCompact(compact(s)).addRecoveryBit(s.recovery).recoverPublicKey(digestOf(message).slice(2))
    return publicKeyToAddress(`0x${point.toHex(false)}`)
  } catch {
    return null
  }
}
export const signSchnorr = (message: string, key: Hex) => toHex(schnorr.sign(digestOf(message).slice(2), key.slice(2), new Uint8Array(32)))
export function verifySchnorr(message: string, signature: Hex, x: Hex) {
  try {
    return schnorr.verify(signature.slice(2), digestOf(message).slice(2), x.slice(2))
  } catch {
    return false
  }
}

/** Signs with a chosen `k`, which no real signer may do twice. */
export function signWithNonce(message: string, key: Hex, k: bigint): Signature {
  const point = secp256k1.ProjectivePoint.BASE.multiply(k).toAffine()
  const r = mod(point.x, N), s = mod(invert(k, N) * (BigInt(digestOf(message)) + r * BigInt(key)), N)
  return { r: word(r), s: word(s), recovery: Number(point.y & 1n) }
}
/** The private key behind two signatures that share `r`, or null if they do not. */
export function keyFromReuse(m1: string, s1: Signature, m2: string, s2: Signature): Hex | null {
  const [z1, z2, a, b, r] = [digestOf(m1), digestOf(m2), s1.s, s2.s, s1.r].map(BigInt)
  if (s1.r !== s2.r || a === b) return null
  const k = mod((z1 - z2) * invert(mod(a - b, N), N), N)
  return word(mod((a * k - z1) * invert(r, N), N))
}

// Seed phrases

export interface PhraseWord { word: string; index: number; bits: string; checksum: number }
/** The words for some entropy. The last word ends in `checksum` bits that are not entropy. */
export function phrase(entropy: Hex): { text: string; words: PhraseWord[] } {
  const size = entropy.length / 2 - 1
  if (size < 16 || size > 32 || size % 4) throw new Error('Entropy is 16 to 32 bytes, in steps of 4.')
  const text = entropyToMnemonic(hexToBytes(entropy), wordlist), words = text.split(' ')
  return { text, words: words.map((w, i) => { const index = wordlist.indexOf(w); return { word: w, index, bits: index.toString(2).padStart(11, '0'), checksum: i === words.length - 1 ? size / 4 : 0 } }) }
}
export const validPhrase = (text: string) => validateMnemonic(text, wordlist)
/** How many words make a valid phrase as the last one, after the others of `text`. */
export const lastWords = (text: string) => { const head = text.split(' ').slice(0, -1).join(' '); return wordlist.filter((w) => validPhrase(`${head} ${w}`)).length }
export const seedOf = (text: string, passphrase = '') => toHex(mnemonicToSeedSync(text, passphrase))

export const PATHS = {
  ethereum: { title: 'Ethereum', path: "m/44'/60'/0'/0", address: (i: Identity) => i.ethereum as string },
  segwit: { title: 'Bitcoin, SegWit', path: "m/84'/0'/0'/0", address: (i: Identity) => i.segwit },
  taproot: { title: 'Bitcoin, Taproot', path: "m/86'/0'/0'/0", address: (i: Identity) => i.taproot },
}
export type PathName = keyof typeof PATHS
export function derive(seed: Hex, path: string): Identity {
  const key = HDKey.fromMasterSeed(hexToBytes(seed)).derive(path).privateKey
  return identity(toHex(key!))
}

/**
 * The private key of an account, from what a watching wallet has (its extended public key) and the
 * private key of one address below it. Hardened derivation exists because of this.
 */
export function parentKey(seed: Hex, account: string, child: number): { watching: string; leaked: Hex; found: Hex; real: Hex } {
  const parent = HDKey.fromMasterSeed(hexToBytes(seed)).derive(account), leaked = toHex(parent.deriveChild(child).privateKey!)
  // Only the public half from here on.
  const watching = HDKey.fromExtendedKey(parent.publicExtendedKey)
  const data = concat([toHex(watching.publicKey!), numberToHex(child, { size: 4 })])
  const left = BigInt(toHex(hmac(sha512, watching.chainCode!, hexToBytes(data)).slice(0, 32)))
  return { watching: parent.publicExtendedKey, leaked, found: word(mod(BigInt(leaked) - left, N)), real: toHex(parent.privateKey!) }
}

// Merkle trees

export const SCHEMES = {
  bitcoin: { title: 'Bitcoin', leaf: (d: string): Hex => sha256d(stringToBytes(d)), pair: (a: Hex, b: Hex): Hex => sha256d(concat([a, b])), repeat: true },
  sorted: { title: 'Sorted pairs, as OpenZeppelin checks them', leaf: (d: string): Hex => keccak256(keccak256(stringToBytes(d))), pair: (a: Hex, b: Hex): Hex => keccak256(BigInt(a) < BigInt(b) ? concat([a, b]) : concat([b, a])), repeat: false },
}
export type SchemeName = keyof typeof SCHEMES
/** From the leaves up to the root. An odd one out is paired with itself (Bitcoin) or moves up. */
export function merkle(leaves: string[], scheme: SchemeName): Hex[][] {
  if (!leaves.length) throw new Error('A tree needs at least one leaf.')
  const { leaf, pair, repeat } = SCHEMES[scheme]
  const levels = [leaves.map(leaf)]
  while (levels.at(-1)!.length > 1) {
    const below = levels.at(-1)!
    levels.push(Array.from({ length: Math.ceil(below.length / 2) }, (_, i) => {
      const a = below[2 * i], b = below[2 * i + 1]
      return b ? pair(a, b) : repeat ? pair(a, a) : a
    }))
  }
  return levels
}
export interface ProofStep { hash: Hex; left: boolean; level: number; index: number }
export function proofOf(levels: Hex[][], leaf: number, scheme: SchemeName): ProofStep[] {
  const out: ProofStep[] = []
  for (let level = 0, i = leaf; level < levels.length - 1; level++, i >>= 1) {
    const sibling = i ^ 1, exists = sibling < levels[level].length
    if (exists || SCHEMES[scheme].repeat) out.push({ hash: levels[level][exists ? sibling : i], left: exists && sibling < i, level, index: exists ? sibling : i })
  }
  return out
}
export const follow = (leaf: string, proof: ProofStep[], scheme: SchemeName): Hex =>
  proof.reduce((h, p) => (p.left ? SCHEMES[scheme].pair(p.hash, h) : SCHEMES[scheme].pair(h, p.hash)), SCHEMES[scheme].leaf(leaf))

// Blocks

const reversed = (h: Hex): Hex => toHex(hexToBytes(h).reverse())
export interface Header { version: number; previous: Hex; root: Hex; time: number; target: Hex; bits: Hex; nonce: number; hash: Hex; valid: boolean }
/** Reads the 80 bytes of a Bitcoin block header. Numbers in it are little-endian, and hashes are shown reversed. */
export function header(raw: Hex): Header {
  const b = hexToBytes(raw)
  if (b.length !== 80) throw new Error(`A Bitcoin header is 80 bytes long. This is ${b.length}.`)
  const v = new DataView(b.buffer, b.byteOffset, 80), part = (from: number, to: number) => reversed(toHex(b.slice(from, to)))
  const compactBits = v.getUint32(72, true), exponent = compactBits >>> 24, mantissa = BigInt(compactBits & 0x7fffff)
  const target = exponent > 3 ? mantissa << BigInt(8 * (exponent - 3)) : mantissa >> BigInt(8 * (3 - exponent))
  const hash = reversed(sha256d(raw))
  return {
    version: v.getInt32(0, true), previous: part(4, 36), root: part(36, 68), time: v.getUint32(68, true), bits: numberToHex(compactBits, { size: 4 }), nonce: v.getUint32(76, true),
    target: word(target & ((1n << 256n) - 1n)), hash, valid: target > 0n && BigInt(hash) <= target,
  }
}

export interface Block { data: string; nonce: number }
export interface Linked extends Block { previous: Hex; hash: Hex; work: boolean }
export const ZERO: Hex = `0x${'0'.repeat(64)}`
export const blockText = (height: number, previous: Hex, data: string) => `${height}|${previous}|${data}|`
/** Links blocks as they are, without mining: whether each has enough work is part of the answer. */
export function link(blocks: Block[], zeros: number): Linked[] {
  let previous = ZERO
  return blocks.map((b, i) => {
    const hash = sha256d(stringToBytes(`${blockText(i, previous, b.data)}${b.nonce}`)), out = { ...b, previous, hash, work: zeroBits(hash) >= zeros }
    previous = hash
    return out
  })
}
