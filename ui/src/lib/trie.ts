// The Merkle Patricia trie, as far as checking a proof from eth_getProof needs it.
import { bytesToHex, hexToBytes, keccak256, type Hex } from 'viem'
import { decode, encode, int, toInt, type Item } from './rlp'

/** keccak256 of the RLP of an empty string: the root of a trie with nothing in it. */
export const EMPTY_ROOT: Hex = '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421'
export const EMPTY_CODE: Hex = '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470'

export const nibbles = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('')

/** Hex-prefix encoding: the first nibble says leaf or extension, and whether the count is odd. */
export function hexPrefix(path: string, leaf: boolean): Uint8Array {
  const odd = path.length % 2
  const all = `${(leaf ? 2 : 0) + odd}${odd ? '' : '0'}${path}`
  return hexToBytes(`0x${all}`)
}

export function unprefix(b: Uint8Array): { path: string; leaf: boolean; flag: number } {
  const all = nibbles(b)
  const flag = parseInt(all[0] ?? 'x', 16)
  if (!(flag <= 3) || (flag % 2 === 0 && all[1] !== '0')) throw new Error('The path of this node is not hex-prefix encoded')
  return { path: all.slice(flag % 2 ? 1 : 2), leaf: flag >= 2, flag }
}

export interface ProofStep {
  kind: 'branch' | 'extension' | 'leaf'
  /** keccak256 of the node, which its parent (or the block header) holds. Undefined: written inside the parent. */
  hash?: Hex
  size: number
  /** Nibbles of the key already used before this node. */
  at: number
  /** Nibbles this node stands for. */
  path: string
  flag?: number
  note: string
}
export type Outcome =
  | { status: 'found'; value: Uint8Array; steps: ProofStep[] }
  | { status: 'absent'; steps: ProofStep[]; why: string }
  /** `at` is the number of the proof node, from 1, that could not be accepted. */
  | { status: 'invalid'; steps: ProofStep[]; why: string; at: number }

/** Walks `proof` from `root` along the nibbles of `key` (already hashed, if the trie hashes its keys). */
export function verifyProof(root: Hex, key: Uint8Array, proof: Hex[]): Outcome {
  const path = nibbles(key)
  const steps: ProofStep[] = []
  let used = 0
  let at = 0
  const invalid = (why: string): Outcome => ({ status: 'invalid', steps, why, at })
  const absent = (why: string): Outcome => (used < proof.length ? invalid('The proof holds more nodes than the walk needs.') : { status: 'absent', steps, why })
  if (root === EMPTY_ROOT && proof.every((p) => p === '0x80')) return { status: 'absent', steps, why: 'The root is that of an empty trie.' }
  let ref: Item = hexToBytes(root)
  let done = 0
  try {
    for (;;) {
      let node: Item
      let hash: Hex | undefined
      let size: number
      if (ref instanceof Uint8Array) {
        at = used + 1
        if (used >= proof.length) return invalid('The proof stops before the walk is finished.')
        const bytes = hexToBytes(proof[used++])
        hash = keccak256(bytes)
        size = bytes.length
        if (hash !== bytesToHex(ref)) return invalid(`Node ${at} hashes to ${hash}, but ${at === 1 ? 'the root' : 'the node above it'} says ${bytesToHex(ref)}.`)
        node = decode(bytes)
      } else {
        node = ref
        size = encode(node).length
      }
      if (!Array.isArray(node)) return invalid('A trie node must be a list.')
      if (node.length === 17) {
        if (done === path.length) {
          const value = node[16] as Uint8Array
          steps.push({ kind: 'branch', hash, size, at: done, path: '', note: 'The key ends here, so the 17th item is its value.' })
          return !value.length ? absent('The 17th item of the branch is empty.') : used < proof.length ? invalid('The proof holds more nodes than the walk needs.') : { status: 'found', value, steps }
        }
        const n = path[done]
        const child: Item = node[parseInt(n, 16)]
        const empty = child instanceof Uint8Array && !child.length
        steps.push({ kind: 'branch', hash, size, at: done, path: n, note: empty ? `Item ${n} is empty: nothing in the trie goes this way.` : `Follow item ${n}, the next nibble of the key.` })
        done++
        if (empty) return absent(`The branch has nothing under nibble ${n}.`)
        if (child instanceof Uint8Array && child.length !== 32) return invalid('A child must be a 32-byte hash or a short node.')
        ref = child
        continue
      }
      if (node.length !== 2 || !(node[0] instanceof Uint8Array)) return invalid('A node must have 17 items or 2.')
      const p = unprefix(node[0])
      const matches = path.startsWith(p.path, done)
      const kind = p.leaf ? 'leaf' : 'extension'
      const ends = p.leaf && done + p.path.length === path.length
      steps.push({ kind, hash, size, at: done, path: p.path, flag: p.flag, note: !matches || (p.leaf && !ends) ? 'This path differs from the key: the key is not in the trie.' : p.leaf ? 'The rest of the key matches: this is its value.' : 'All keys below share these nibbles. Skip them.' })
      if (!matches || (p.leaf && !ends)) return absent(`The only ${kind} this way has another path, so the key is not there.`)
      done += p.path.length
      if (p.leaf) {
        if (!(node[1] instanceof Uint8Array)) return invalid('The value of a leaf must be a byte string.')
        return used < proof.length ? invalid('The proof holds more nodes than the walk needs.') : { status: 'found', value: node[1], steps }
      }
      ref = node[1]
    }
  } catch (e) {
    return invalid((e as Error).message)
  }
}

export interface Account { nonce: bigint; balance: bigint; storageRoot: Hex; codeHash: Hex }
export const accountKey = (address: Hex) => hexToBytes(keccak256(address))
export const slotKey = (slot: bigint) => hexToBytes(keccak256(`0x${slot.toString(16).padStart(64, '0')}`))

export function decodeAccount(value: Uint8Array): Account {
  const f = decode(value)
  if (!Array.isArray(f) || f.length !== 4 || f.some(Array.isArray)) throw new Error('An account is a list of four values')
  const [nonce, balance, storageRoot, codeHash] = f as Uint8Array[]
  return { nonce: toInt(nonce), balance: toInt(balance), storageRoot: bytesToHex(storageRoot), codeHash: bytesToHex(codeHash) }
}
export const encodeAccount = (a: Account) => encode([int(a.nonce), int(a.balance), hexToBytes(a.storageRoot), hexToBytes(a.codeHash)])

/** What a forger would send: the same proof with another value in its last node. */
export function forge(proof: Hex[], value: Uint8Array): Hex[] {
  const leaf = decode(hexToBytes(proof[proof.length - 1])) as Item[]
  return [...proof.slice(0, -1), bytesToHex(encode([leaf[0], value]))]
}
