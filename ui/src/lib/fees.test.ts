import { describe, expect, it } from 'vitest'
import { bitsSet, bloomBits, bloomOf, mightContain } from './bloom'
import { fakeExponential, GAS_PER_BLOB, nextBaseFee, nextExcessBlobGas, type BlobParams } from './fees'

describe('base fee', () => {
  // Blocks of Anvil: full, then empty.
  it('matches what a node did', () => {
    expect(nextBaseFee(118_114_322n, 30_000_000n, 30_000_000n)).toBe(132_878_612n)
    expect(nextBaseFee(132_878_612n, 0n, 30_000_000n)).toBe(116_268_786n)
    expect(nextBaseFee(100n, 15_000_000n, 30_000_000n)).toBe(100n)
  })
  it('rises by at least 1 wei and truncates on the way down', () => {
    expect(nextBaseFee(7n, 15_000_001n, 30_000_000n)).toBe(8n)
    expect(nextBaseFee(7n, 0n, 30_000_000n)).toBe(7n)
  })
})

describe('blob gas', () => {
  // The cases of go-ethereum's TestFakeExponential, for the function of EIP-4844.
  it.each([
    [1, 0, 1, 1], [38493, 0, 1000, 38493], [0, 1234, 2345, 0], [1, 2, 1, 6], [1, 4, 2, 6], [1, 3, 1, 16], [1, 6, 2, 18], [1, 4, 1, 49],
    [1, 8, 2, 50], [10, 8, 2, 542], [11, 8, 2, 596], [1, 5, 1, 136], [1, 5, 2, 11], [2, 5, 2, 23], [1, 50000000, 2225652, 5709098764],
  ])('fake_exponential(%i, %i, %i) = %i', (f, n, d, want) => expect(fakeExponential(BigInt(f), BigInt(n), BigInt(d))).toBe(BigInt(want)))

  const p: BlobParams = { target: 10n, max: 15n, fraction: 8_346_193n, minFee: 1n, baseCost: 8192n }
  const blobs = (n: bigint) => n * GAS_PER_BLOB
  it('falls to zero below the target', () => expect(nextExcessBlobGas({ excess: 0n, used: blobs(9n), baseFee: 1n }, p)).toBe(0n))
  it('adds what is above the target, when gas is cheap next to blob gas', () => expect(nextExcessBlobGas({ excess: blobs(2n), used: blobs(12n), baseFee: 1n }, p)).toBe(blobs(4n)))
  it('uses the reserve price of EIP-7918 otherwise', () => expect(nextExcessBlobGas({ excess: 0n, used: blobs(12n), baseFee: 1_000_000_000n }, p)).toBe(blobs(4n)))
})

describe('log filter', () => {
  // A receipt of Anvil: one log, the address and one topic.
  const address = '0x0165878a594ca255338adfa4d48449f69242eb8f'
  const topic = `0x${'7'.padStart(64, '0')}` as const
  // Its logsBloom: these bytes, all others zero.
  const real = new Uint8Array(256)
  for (const [at, byte] of [[50, 0x10], [65, 0x10], [66, 0x20], [127, 0x04], [195, 0x04], [218, 0x01]]) real[at] = byte
  it('is the one the node computed', () => {
    const bloom = bloomOf([{ address, topics: [topic] }])
    expect(bloom).toEqual(real)
    expect(bitsSet(bloom)).toBe(new Set([...bloomBits(address), ...bloomBits(topic)]).size)
    expect(mightContain(bloom, topic)).toBe(true)
    expect(mightContain(bloom, `0x${'8'.padStart(64, '0')}`)).toBe(false)
  })
})
