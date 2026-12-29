import { describe, expect, it } from 'vitest'
import { apply, delegateOf, leafHash, proofOf, replay, rootOf, witness, type Leaf } from './learn-accounts-model'

const leaf = (i: number, balance: bigint): Leaf => ({ owner: `0x${String(i).repeat(40)}`, balance, exited: 0n, nonce: 0n })
const genesis = [leaf(1, 5n), leaf(2, 3n), leaf(3, 2n), leaf(4, 0n)]

describe('rollup state', () => {
  it('has the leaves and root that Rollup.sol computes', () => {
    // From `forge test` against samples/accounts-lab with the same leaves.
    expect(leafHash(genesis[0])).toBe('0xd1ec2e3d3dc7ccd5cb19144903355d51ff5748f504c50962eaeba5ccae79e74d')
    expect(rootOf(genesis)).toBe('0xf40f25c01877ba6f907b55b5023245cfc91d84a377c72d2f8bac7361ab96e784')
  })
  it('keeps the total, apart from what is moved out', () => {
    const [a, b, c] = replay(genesis, [{ from: 0, to: 1, amount: 2n }, { from: 1, to: 2, amount: 1n }, { from: 2, to: 2, amount: 1n }])
    expect([a, b, c].map((s) => s.reduce((n, l) => n + l.balance + l.exited, 0n))).toEqual([10n, 10n, 10n])
    expect(c.map((l) => l.balance)).toEqual([3n, 4n, 2n, 0n])
    expect(c[2].exited).toBe(1n)
    expect(() => apply(genesis, { from: 3, to: 0, amount: 1n })).toThrow(/does not hold enough/)
  })
  it('proves the receiver against the tree after the sender has paid', () => {
    const w = witness(genesis, [{ from: 0, to: 1, amount: 2n }], 0)
    expect(w.sender).toEqual(genesis[0])
    expect(w.senderProof).toEqual(proofOf(genesis, 0))
    expect(w.receiverProof[0]).toBe(leafHash({ ...genesis[0], balance: 3n, nonce: 1n }))
  })
})

describe('delegation designator', () => {
  it('reads the address after 0xef0100', () => {
    expect(delegateOf(`0xef0100${'ab'.repeat(20)}`)).toBe(`0x${'ab'.repeat(20)}`)
    expect(delegateOf('0x')).toBeUndefined()
    expect(delegateOf('0x6001600101')).toBeUndefined()
  })
})
