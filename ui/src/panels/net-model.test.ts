import { describe, expect, it } from 'vitest'
import { attest, network, nextStep, spread, status, unbacked, type Seen } from './net-model'

const seen = (over: Partial<Seen> = {}, amount = 100n): Seen => ({
  id: '0x1', from: 'A', block: 10, signatures: null, delivered: 0, processed: false,
  message: { fromChain: 1n, fromBridge: '0x0', toChain: 2n, toBridge: '0x0', nonce: 0n, recipient: '0x0', amount },
  ...over,
})

describe('bridge messages', () => {
  it('wait for confirmations, are signed, then delivered', () => {
    expect(status(seen(), 11, 2)).toBe('waiting')
    expect(attest(seen(), 11, 2)).toBe('wait')
    expect(status(seen(), 12, 2)).toBe('ready')
    expect(attest(seen(), 12, 2)).toBe('sign')
    expect(status(seen({ signatures: [] }), 12, 2)).toBe('signed')
    expect(status(seen({ delivered: 1, processed: true }), 12, 2)).toBe('delivered')
  })
  it('notice a reorg on the source', () => {
    expect(status(seen({ block: null }), 20, 0)).toBe('dropped')
    expect(attest(seen({ block: null }), 20, 0)).toBe('refuse')
    expect(status(seen({ block: null, processed: true }), 20, 0)).toBe('unbacked')
    // Signatures given before the reorg are still out there.
    expect(status(seen({ block: null, signatures: [] }), 20, 0)).toBe('signed')
  })
  it('are relayed oldest first, skipping what cannot move', () => {
    const list = [seen({ id: '0x1', block: null }), seen({ id: '0x2', block: 12 }), seen({ id: '0x3', block: 9 })]
    expect(nextStep(list, { A: 12, B: 0 }, 2)).toMatchObject({ m: { id: '0x3' }, action: 'sign' })
    expect(nextStep(list, { A: 10, B: 0 }, 2)).toBeNull()
  })
  it('keep the books', () => {
    // 100 locked, 100 minted.
    expect(unbacked(100n, 100n, [seen({ processed: true })])).toBe(0n)
    // 30 burned and not yet released: still covered.
    expect(unbacked(100n, 70n, [seen({ from: 'B', processed: false }, 30n)])).toBe(0n)
    // The lock was reorged away but the tokens exist.
    expect(unbacked(0n, 100n, [])).toBe(100n)
    // Released, then the burn was reorged away: the burned tokens are back.
    expect(unbacked(70n, 100n, [])).toBe(30n)
  })
})

describe('gossip model', () => {
  // 0 -10- 1 -10- 2, a slow direct link 0 -50- 2, and 2 -5- 3.
  const links = [{ a: 0, b: 1, ms: 10 }, { a: 1, b: 2, ms: 10 }, { a: 0, b: 2, ms: 50 }, { a: 2, b: 3, ms: 5 }]
  it('delivers along the fastest path and counts the redundant copies', () => {
    const { order, messages } = spread(4, links, 0)
    expect(order.map((a) => [a.node, a.at, a.from, a.hops])).toEqual([[0, 0, null, 0], [1, 10, 0, 1], [2, 20, 1, 2], [3, 25, 2, 3]])
    // 0 sends 2, 1 sends 1, 2 sends 2, 3 sends none; three of the five were needed.
    expect(messages).toBe(5)
  })
  it('is connected and the same for the same seed', () => {
    const net = network(7, 20, 3, 10, 100)
    expect(net).toEqual(network(7, 20, 3, 10, 100))
    expect(net).not.toEqual(network(8, 20, 3, 10, 100))
    expect(net).toHaveLength(30)
    expect(net.every((l) => l.ms >= 10 && l.ms <= 100)).toBe(true)
    expect(spread(20, net, 0).order).toHaveLength(20)
  })
})
