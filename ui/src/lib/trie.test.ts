import { bytesToHex, hexToBytes, keccak256, stringToBytes, type Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { encode, int, toInt, decode, type Item } from './rlp'
import { accountKey, decodeAccount, EMPTY_ROOT, encodeAccount, forge, hexPrefix, nibbles, slotKey, unprefix, verifyProof } from './trie'
import real from './trie.fixture.json'

// Enough of a trie builder to make the published roots, and proofs to check against them.
type Entry = [path: string, value: Uint8Array]
const EMPTY = new Uint8Array()
function build(entries: Entry[]): Item {
  if (!entries.length) return EMPTY
  if (entries.length === 1) return [hexPrefix(entries[0][0], true), entries[0][1]]
  let shared = 0
  while (entries.every(([p]) => p.length > shared && p[shared] === entries[0][0][shared])) shared++
  if (shared) return [hexPrefix(entries[0][0].slice(0, shared), false), ref(build(entries.map(([p, v]) => [p.slice(shared), v])))]
  const children = [...'0123456789abcdef'].map((n) => ref(build(entries.filter(([p]) => p[0] === n).map(([p, v]) => [p.slice(1), v]))))
  return [...children, entries.find(([p]) => !p)?.[1] ?? EMPTY]
}
/** Small nodes are written inside their parent; the others are referred to by hash, and kept here. */
const nodes = new Map<string, Item>()
function ref(node: Item): Item {
  if (node === EMPTY || encode(node).length < 32) return node
  const hash = keccak256(encode(node))
  nodes.set(hash, node)
  return hexToBytes(hash)
}
function trie(pairs: [Uint8Array, Uint8Array][]) {
  const root = build(pairs.map(([k, v]) => [nibbles(k), v]))
  return { root: keccak256(encode(root)), prove: (key: Uint8Array) => [root, ...below(root, nibbles(key))].map((n) => bytesToHex(encode(n))) }
}
/** The nodes under this one on the way to a key that eth_getProof would list. */
function below(node: Item, path: string): Item[] {
  const list = node as Item[]
  let child: Item
  if (list.length === 17) {
    if (!path) return []
    child = list[parseInt(path[0], 16)]
    path = path.slice(1)
  } else {
    const p = unprefix(list[0] as Uint8Array)
    if (p.leaf || !path.startsWith(p.path)) return []
    child = list[1]
    path = path.slice(p.path.length)
  }
  if (Array.isArray(child)) return below(child, path)
  if (!child.length) return []
  const next = nodes.get(bytesToHex(child))!
  return [next, ...below(next, path)]
}

const words = (pairs: Record<string, string>) => Object.entries(pairs).map(([k, v]) => [stringToBytes(k), stringToBytes(v)] as [Uint8Array, Uint8Array])

describe('hex-prefix encoding', () => {
  // The four examples of the ethereum.org page on the trie.
  it.each([['12345', false, '0x112345'], ['012345', false, '0x00012345'], ['0f1cb8', true, '0x200f1cb8'], ['f1cb8', true, '0x3f1cb8']] as const)('%s', (path, leaf, want) => {
    expect(bytesToHex(hexPrefix(path, leaf))).toBe(want)
    expect(unprefix(hexToBytes(want))).toMatchObject({ path, leaf })
  })
})

describe('proofs', () => {
  // ethereum/tests, trietest.json: "puppy" and "dogs".
  it.each([
    [{ do: 'verb', horse: 'stallion', doge: 'coin', dog: 'puppy' }, '0x5991bb8c6514148a29db676a14ac506cd2cd5775ace63c30a4fe457715e9ac84'],
    [{ doe: 'reindeer', dog: 'puppy', dogglesworth: 'cat' }, '0x8aad789dff2f538bca5d8ea56e8abe10f4c7ba3a5dea95fea4cd6e7c3a1168d3'],
  ])('of the published trie %#, for every key and for absent ones', (pairs, root) => {
    const t = trie(words(pairs as Record<string, string>))
    expect(t.root).toBe(root)
    for (const [k, v] of words(pairs as Record<string, string>)) expect(verifyProof(t.root, k, t.prove(k))).toMatchObject({ status: 'found', value: v })
    for (const k of ['d', 'cat', 'dogs', 'doges', 'z']) expect(verifyProof(t.root, stringToBytes(k), t.prove(stringToBytes(k))).status, k).toBe('absent')
  })

  // Recorded from `cast proof` against Anvil: a contract with four slots, and the root of that block.
  const account = () => verifyProof(real.stateRoot as Hex, accountKey(real.address as Hex), real.accountProof as Hex[])
  it('of an account from a node', () => {
    const out = account()
    if (out.status !== 'found') throw new Error(out.status)
    const a = decodeAccount(out.value)
    expect(a).toEqual({ nonce: BigInt(real.nonce), balance: BigInt(real.balance), storageRoot: real.storageHash, codeHash: real.codeHash })
    expect(bytesToHex(encodeAccount(a))).toBe(bytesToHex(out.value))
  })
  it('of a slot that was written, and one that never was', () => {
    const [written, never] = real.storageProof
    const a = verifyProof(real.storageHash as Hex, slotKey(2n), written.proof as Hex[])
    expect(a.status === 'found' && toInt(decode(a.value) as Uint8Array)).toBe(300n)
    expect(verifyProof(real.storageHash as Hex, slotKey(9n), never.proof as Hex[]).status).toBe('absent')
  })
  it('refuses a changed value, a shortened proof, a longer one and another root', () => {
    const proof = real.accountProof as Hex[]
    const key = accountKey(real.address as Hex)
    const value = (account() as { value: Uint8Array }).value
    const richer = encodeAccount({ ...decodeAccount(value), balance: 10n ** 24n })
    expect(verifyProof(real.stateRoot as Hex, key, forge(proof, richer))).toMatchObject({ status: 'invalid', at: proof.length })
    expect(verifyProof(real.stateRoot as Hex, key, proof.slice(0, -1)).status).toBe('invalid')
    expect(verifyProof(real.stateRoot as Hex, key, [...proof, proof[0]]).status).toBe('invalid')
    expect(verifyProof(EMPTY_ROOT, key, proof)).toMatchObject({ status: 'invalid', at: 1 })
    // A proof for one key says nothing about another.
    expect(verifyProof(real.stateRoot as Hex, accountKey('0x0000000000000000000000000000000000001234'), proof).status).not.toBe('found')
  })
  it('knows the empty trie', () => {
    expect(keccak256(encode(EMPTY))).toBe(EMPTY_ROOT)
    expect(verifyProof(EMPTY_ROOT, slotKey(0n), []).status).toBe('absent')
    expect(verifyProof(EMPTY_ROOT, slotKey(0n), ['0x80']).status).toBe('absent')
    expect(bytesToHex(int(0))).toBe('0x')
  })
})
