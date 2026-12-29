import { keccak256, sha256, stringToBytes, type Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import * as f from './foundations'

const ABANDON = 'abandon '.repeat(11) + 'about'
const GENESIS: Hex = '0x0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c'

describe('hashes', () => {
  it('match published values', () => {
    expect(sha256(stringToBytes('abc'))).toBe('0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(f.HASHES.keccak256.f(stringToBytes(''))).toBe('0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470')
    expect(f.sha256d(stringToBytes('hello'))).toBe('0x9595c9df90075148eb06860365df33584b75bff782a510c6cd4883a419833d50')
  })
  it('counts bits', () => {
    expect([f.differing('0xff00', '0x0f01'), f.zeroBits('0x001f'), f.zeroBits('0x0000'), f.zeroBits('0x80')]).toEqual([5, 11, 16, 0])
    const found = f.search('block', 10, 0, 100_000)!
    expect(f.zeroBits(f.sha256d(stringToBytes(`block${found.nonce}`)))).toBeGreaterThanOrEqual(10)
    expect(f.search('block', 10, 0, found.nonce)).toBeNull()
  })
})

describe('keys', () => {
  // The key 1 is known everywhere.
  const one = f.identity(f.parseKey('1'))
  it('gives the known addresses of the key 1', () => {
    expect(one.compressed).toBe('0x0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798')
    expect(one.ethereum).toBe('0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf')
    expect(one.legacy).toBe('1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH')
    expect(one.segwit).toBe('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4')
  })
  it('refuses what is no key', () => {
    for (const bad of ['', '0', 'x', '-1', '1.5', '0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141']) expect(() => f.parseKey(bad), bad).toThrow()
  })
  it('signs, verifies and recovers', () => {
    const s = f.signEcdsa('pay Bob 1', one.key), other = f.identity(f.parseKey('2'))
    expect([f.verifyEcdsa('pay Bob 1', s, one.compressed), f.verifyEcdsa('pay Bob 9', s, one.compressed), f.verifyEcdsa('pay Bob 1', s, other.compressed)]).toEqual([true, false, false])
    expect(f.recover('pay Bob 1', s)).toBe(one.ethereum)
    expect(f.recover('pay Bob 9', s)).not.toBe(one.ethereum)
    const t = f.signSchnorr('pay Bob 1', one.key)
    expect([f.verifySchnorr('pay Bob 1', t, one.x), f.verifySchnorr('pay Bob 9', t, one.x), f.verifySchnorr('pay Bob 1', t, other.x)]).toEqual([true, false, false])
  })
  it('gives the key away when a nonce is used twice, and only then', () => {
    const key = f.parseKey('123456789123456789'), id = f.identity(key)
    const a = f.signWithNonce('first', key, 4242n), b = f.signWithNonce('second', key, 4242n), c = f.signWithNonce('second', key, 4243n)
    expect([f.verifyEcdsa('first', a, id.compressed), f.recover('first', a)]).toEqual([true, id.ethereum])
    expect(f.keyFromReuse('first', a, 'second', b)).toBe(key)
    expect(f.keyFromReuse('first', a, 'second', c)).toBeNull()
  })
})

describe('seed phrases', () => {
  it('follows BIP-39', () => {
    const p = f.phrase(`0x${'00'.repeat(16)}`)
    expect(p.text).toBe(ABANDON)
    expect(p.words[11]).toEqual({ word: 'about', index: 3, bits: '00000000011', checksum: 4 })
    expect(f.seedOf(ABANDON, 'TREZOR')).toBe('0xc55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04')
    expect([f.validPhrase(ABANDON), f.validPhrase('abandon '.repeat(12).trim())]).toEqual([true, false])
    const long = f.phrase(`0x${'ff'.repeat(32)}`)
    expect([long.words.length, f.lastWords(long.text), f.lastWords(ABANDON)]).toEqual([24, 8, 128])
    for (const bad of ['0x', '0x00', `0x${'00'.repeat(17)}`] as Hex[]) expect(() => f.phrase(bad)).toThrow()
  })
  it('derives the published addresses of BIP-84, BIP-86 and Ethereum', () => {
    const seed = f.seedOf(ABANDON)
    expect(f.derive(seed, "m/84'/0'/0'/0/0").segwit).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')
    expect(f.derive(seed, "m/86'/0'/0'/0/0").taproot).toBe('bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr')
    expect(f.derive(seed, "m/44'/60'/0'/0/0").ethereum).toBe('0x9858EfFD232B4033E47d90003D41EC34EcaEda94')
  })
  it('finds a parent key from one child and the public half', () => {
    const r = f.parentKey(f.seedOf(ABANDON), "m/84'/0'/0'/0", 5)
    expect(r.found).toBe(r.real)
    expect(r.watching).toMatch(/^xpub/)
  })
})

describe('Merkle trees', () => {
  it.each(['bitcoin', 'sorted'] as const)('proves every leaf (%s)', (scheme) => {
    for (let n = 1; n <= 9; n++) {
      const leaves = Array.from({ length: n }, (_, i) => `leaf ${i}`), levels = f.merkle(leaves, scheme), root = levels.at(-1)![0]
      leaves.forEach((leaf, i) => {
        const proof = f.proofOf(levels, i, scheme)
        expect(f.follow(leaf, proof, scheme), `${n}/${i}`).toBe(root)
        expect(f.follow(`${leaf}!`, proof, scheme)).not.toBe(root)
      })
    }
  })
  it('has the ambiguity of Bitcoin trees only there', () => {
    const root = (l: string[], s: f.SchemeName) => f.merkle(l, s).at(-1)![0]
    expect(root(['a', 'b', 'c'], 'bitcoin')).toBe(root(['a', 'b', 'c', 'c'], 'bitcoin'))
    expect(root(['a', 'b', 'c'], 'sorted')).not.toBe(root(['a', 'b', 'c', 'c'], 'sorted'))
    expect(f.SCHEMES.sorted.leaf('a')).toBe(keccak256(keccak256(stringToBytes('a'))))
  })
})

describe('blocks', () => {
  it('reads the first Bitcoin block', () => {
    const h = f.header(GENESIS)
    expect(h.hash).toBe('0x000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f')
    expect(h.root).toBe('0x4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b')
    expect([h.version, h.time, h.bits, h.nonce, h.valid]).toEqual([1, 1231006505, '0x1d00ffff', 2083236893, true])
    expect(h.target).toBe(`0x00000000ffff${'0'.repeat(52)}`)
    expect(f.header(GENESIS.replace(/7c$/, '7d') as Hex).valid).toBe(false)
    expect(() => f.header('0x00')).toThrow('80 bytes')
  })
  it('breaks every later link when one block changes', () => {
    const mined: f.Block[] = []
    for (const data of ['one', 'two', 'three']) {
      const previous = f.link(mined, 8).at(-1)?.hash ?? f.ZERO
      mined.push({ data, nonce: f.search(f.blockText(mined.length, previous, data), 8, 0, 1e6)!.nonce })
    }
    expect(f.link(mined, 8).map((b) => b.work)).toEqual([true, true, true])
    const changed = f.link([mined[0], { ...mined[1], data: 'TWO' }, mined[2]], 8)
    expect(changed[0].work).toBe(true)
    expect(changed[2].previous).not.toBe(f.link(mined, 8)[2].previous)
  })
})
