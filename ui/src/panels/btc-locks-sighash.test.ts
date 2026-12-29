import { schnorr } from '@noble/curves/secp256k1'
import { bytesToHex, hexToBytes } from '@noble/curves/abstract/utils'
import { describe, expect, it } from 'vitest'
import vectors from '../../../crates/core/tests/data/bitcoin/bip341_wallet_vectors.json'
import { branchHash, controlBlock, leafHash, segwitSighash, serialize, taprootSighash, tweak, tweakedKey, type Spend } from './btc-locks-sighash'
import { num } from './btc-locks-conditions'

/** Reads a transaction without witnesses, as the published examples give it. */
function parse(hex: string): Spend {
  const b = hexToBytes(hex)
  let at = 0
  const take = (n: number) => b.slice(at, (at += n))
  const num = (n: number) => [...take(n)].reduceRight((s, x) => s * 256 + x, 0)
  const list = <T>(f: () => T) => Array.from({ length: num(1) }, f)
  const version = num(4)
  const inputs = list(() => { const txid = bytesToHex(take(32).reverse()), vout = num(4); take(num(1)); return { txid, vout, sequence: num(4) } })
  const outputs = list(() => ({ sats: num(8), script: take(num(1)) }))
  return { version, inputs, outputs, locktime: num(4) }
}

describe('BIP-143', () => {
  it('matches the native P2WPKH example of the BIP', () => {
    const raw = '0100000002fff7f7881a8099afa6940d42d1e7f6362bec38171ea3edf433541db4e4ad969f0000000000eeffffffef51e1b804cc89d182d279655c3aa89e815b1b309fe287d9b2b55d57b90ec68a0100000000ffffffff02202cb206000000001976a9148280b37df378db99f66f85c95a783a76ac7a6d5988ac9093510d000000001976a9143bde42dbee7e4dbe6a21b2d50ce2f0167faa815988ac11000000'
    const tx = parse(raw)
    expect(bytesToHex(serialize(tx))).toBe(raw)
    const code = hexToBytes('76a9141d0f172a0ecb48aee1be1f2687d2963ae33f71a188ac')
    expect(bytesToHex(segwitSighash(tx, 1, code, 600000000))).toBe('c37af31116d1b27caf68aae9e3ac82f1477929014d5b917657d0eb49478cb670')
  })
})

describe('BIP-341 wallet vectors', () => {
  const k = vectors.keyPathSpending[0]
  const tx = parse(k.given.rawUnsignedTx)
  const spent = k.given.utxosSpent.map((u) => ({ sats: u.amountSats, script: hexToBytes(u.scriptPubKey) }))
  it('signature hashes and signing keys of every key path input', () => {
    expect(k.inputSpending.length).toBe(7)
    for (const i of k.inputSpending) {
      const { txinIndex, hashType, internalPrivkey, merkleRoot } = i.given
      const hash = taprootSighash(tx, txinIndex, spent, hashType)
      expect(bytesToHex(hash)).toBe(i.intermediary.sigHash)
      const key = tweakedKey(hexToBytes(internalPrivkey), merkleRoot ? hexToBytes(merkleRoot) : undefined)
      expect(bytesToHex(key)).toBe(i.intermediary.tweakedPrivkey)
      const signature = i.expected.witness[0].slice(0, 128)
      expect(bytesToHex(schnorr.sign(hash, key, new Uint8Array(32)))).toBe(signature)
    }
  })
  it('script trees, output keys and control blocks', () => {
    type Tree = null | { script: string; leafVersion: number } | Tree[]
    interface Leaf { hash: Uint8Array; version: number; path: Uint8Array[]; id: number }
    for (const v of vectors.scriptPubKey) {
      const leaves: Leaf[] = []
      const walk = (t: Tree): { hash: Uint8Array; under: Leaf[] } => {
        if (Array.isArray(t)) {
          const [a, b] = t.map(walk)
          for (const l of a.under) l.path.push(b.hash)
          for (const l of b.under) l.path.push(a.hash)
          return { hash: branchHash(a.hash, b.hash), under: [...a.under, ...b.under] }
        }
        const s = t as { id: number; script: string; leafVersion: number }
        const leaf = { hash: leafHash(hexToBytes(s.script), s.leafVersion), version: s.leafVersion, path: [], id: s.id }
        leaves[s.id] = leaf
        return { hash: leaf.hash, under: [leaf] }
      }
      const tree = v.given.scriptTree as unknown as Tree
      const root = tree ? walk(tree).hash : undefined
      expect(root ? bytesToHex(root) : null).toBe(v.intermediary.merkleRoot)
      const internal = hexToBytes(v.given.internalPubkey), q = tweak(internal, root)
      expect(bytesToHex(q.output)).toBe(v.intermediary.tweakedPubkey)
      const blocks = (v.expected as { scriptPathControlBlocks?: string[] }).scriptPathControlBlocks
      if (blocks) expect(leaves.map((l) => bytesToHex(controlBlock(internal, q.parity, l.path, l.version)))).toEqual(blocks)
    }
  })
})

describe('scripts of the locks', () => {
  it('writes numbers as scripts do', () => {
    expect([1, 16, 17, 127, 128, 255, 256, 500000].map((n) => bytesToHex(num(n, '').code))).toEqual(['51', '60', '0111', '017f', '028000', '02ff00', '020001', '0320a107'])
  })
})
