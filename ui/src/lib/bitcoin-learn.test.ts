import { secp256k1 } from '@noble/curves/secp256k1'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils'
import { describe, expect, it } from 'vitest'
import * as b from './bitcoin-learn'

describe('difficulty', () => {
  it('reads and writes the compact form', () => {
    expect(b.toTarget(0x1d00ffff)).toBe(0xffffn << 208n)
    for (const bits of [0x1d00ffff, 0x1d00d86a, 0x1c05a3f4, 0x1c387f6f, 0x207fffff]) expect(b.toBits(b.toTarget(bits))).toBe(bits)
    expect(b.difficulty(0x1d00ffff)).toBe(1)
    expect(b.difficulty(0x1d00d86a)).toBeCloseTo(1.1829, 3)
  })
  // The cases of Bitcoin Core's pow_tests.cpp, from the main chain.
  it.each([
    [0x1d00ffff, 1261130161, 1262152739, 0x1d00d86a],
    [0x1d00ffff, 1231006505, 1233061996, 0x1d00ffff],
    [0x1c05a3f4, 1279008237, 1279297671, 0x1c0168fd],
    [0x1c387f6f, 1263163443, 1269211443, 0x1d00e1fd],
  ])('retargets %s as the chain did', (bits, first, last, next) => expect(b.retarget(bits, first, last).bits).toBe(next))
  it('follows the miners in the model', () => {
    const rows = b.miners(0.5, 2, 6)
    expect(rows[1].minutes).toBeCloseTo(10, 1)
    expect(rows[2].minutes).toBeCloseTo(20, 1)
    expect(rows[3].minutes).toBeCloseTo(10, 1)
    expect(rows[3].difficulty).toBeCloseTo(0.5, 2)
  })
})

describe('section 11 of the paper', () => {
  const table: [number, [number, number][]][] = [
    [0.1, [[0, 1], [1, 0.2045873], [2, 0.0509779], [3, 0.0131722], [4, 0.0034552], [5, 0.0009137], [6, 0.0002428], [7, 0.0000647], [8, 0.0000173], [9, 0.0000046], [10, 0.0000012]]],
    [0.3, [[0, 1], [5, 0.1773523], [10, 0.0416605], [15, 0.0101008], [20, 0.0024804], [25, 0.0006132], [30, 0.0001522], [35, 0.0000379], [40, 0.0000095], [45, 0.0000024], [50, 0.0000006]]],
  ]
  it.each(table)('gives the published table for q=%s', (q, rows) => {
    for (const [z, p] of rows) expect(b.catchUp(q, z).toFixed(7), `z=${z}`).toBe(p.toFixed(7))
  })
  it('gives the blocks needed to stay below 0.1%', () => {
    expect([0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45].map((q) => b.blocksNeeded(q, 0.001))).toEqual([5, 8, 11, 15, 24, 41, 89, 340])
  })
})

describe('signing', () => {
  // BIP-143, "Native P2WPKH", second input.
  const draft: b.Draft = {
    ins: [
      { txid: '9f96ade4b41d5433f4eda31e1738ec2b36f6e7d1420d94a6af99801a88f7f7ff', vout: 0, sequence: 0xffffffee, witness: [] },
      { txid: '8ac60eb9575db5b2d987e29f301b5b819ea83a5c6579d282d189cc04b8e151ef', vout: 1, sequence: 0xffffffff, witness: [] },
    ],
    outs: [
      { sats: 112340000, script: hexToBytes('76a9148280b37df378db99f66f85c95a783a76ac7a6d5988ac') },
      { sats: 223450000, script: hexToBytes('76a9143bde42dbee7e4dbe6a21b2d50ce2f0167faa815988ac') },
    ],
  }
  const key = hexToBytes('619c335025c7f4012e556c2a58b2506e30b8511b53ade95ea316fd8c3286feb9')
  const hash = b.sighash(draft, 1, hexToBytes('76a9141d0f172a0ecb48aee1be1f2687d2963ae33f71a188ac'), 600000000, 1, 17)
  it('hashes and signs as BIP-143 says', () => {
    expect(bytesToHex(hash)).toBe('c37af31116d1b27caf68aae9e3ac82f1477929014d5b917657d0eb49478cb670')
    expect(bytesToHex(b.signature(hash, key))).toBe('304402203609e17b84f6a7d30c80bfa610b5b4542f32a8a0d5447a12fb1366d7f01cc44a0220573a954c4518331561406f90300e8f3358f51928d43c212a8caed02de67eebee01')
    expect(secp256k1.verify(b.signature(hash, key).slice(0, -1), hash, b.publicKey(key))).toBe(true)
  })
  it('writes the unsigned transaction byte for byte', () => {
    expect(b.serialize(draft, false, 1, 17)).toBe('0100000002fff7f7881a8099afa6940d42d1e7f6362bec38171ea3edf433541db4e4ad969f0000000000eeffffffef51e1b804cc89d182d279655c3aa89e815b1b309fe287d9b2b55d57b90ec68a0100000000ffffffff02202cb206000000001976a9148280b37df378db99f66f85c95a783a76ac7a6d5988ac9093510d000000001976a9143bde42dbee7e4dbe6a21b2d50ce2f0167faa815988ac11000000')
  })
})
