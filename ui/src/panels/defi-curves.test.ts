import { describe, expect, it } from 'vitest'
import { activeLiquidity, arbProfit, bestArb, efficiency, flashFee, inflationAttack, invariantD, otherReserve, rangeAmounts, rangeSwap, stableQuote, toShares } from './defi-curves'
import { WAD } from './defi-model'

const e = (n: number) => BigInt(n) * WAD

describe('flash arbitrage', () => {
  const cheap = { weth: e(100), usd: e(200_000) }, dear = { weth: e(50), usd: e(110_000) }
  it('charges 0.09%, rounded up', () => {
    expect(flashFee(e(5000))).toBe((e(45)) / 10n)
    expect(flashFee(1n)).toBe(1n)
  })
  it('finds the most profitable size, and loses beyond it', () => {
    const best = bestArb(cheap, dear)
    const at = (x: number) => arbProfit(e(x), cheap, dear)
    const b = Math.round(best)
    expect(at(b)).toBeGreaterThan(at(b - 200))
    expect(at(b)).toBeGreaterThan(at(b + 200))
    expect(at(100_000)).toBeLessThan(0n)
    expect(bestArb(dear, cheap)).toBe(0)
  })
})

describe('vault', () => {
  it('lets a donation take the whole deposit from the naive vault', () => {
    const a = inflationAttack(e(10_000), e(10_000), null)
    expect(a.victimShares).toBe(0n)
    expect(a.profit).toBe(e(10_000))
    expect(a.victimValue).toBe(0n)
  })
  it('makes the attacker pay with virtual shares', () => {
    const a = inflationAttack(e(10_000), e(10_000), 3)
    expect(a.attackerShares).toBe(1000n)
    expect(a.victimShares).toBe(1999n)
    // 1,000 of 3,999 shares of 20,000 USD + 1 wei + the virtual wei.
    expect(a.attackerGets).toBe((1000n * (e(20_000) + 2n)) / 3999n)
    expect(a.profit).toBeLessThan(e(-4998))
    expect(toShares(e(550), e(1000), e(1100), null)).toBe(e(500))
  })
})

describe('concentrated liquidity', () => {
  // L = 3000 between 1600 and 3600 at 2500: 10 token0 and 30,000 token1.
  const r = { liquidity: 3000, sa: 40, sb: 60 }
  it('holds what the range says', () => {
    const [x, y] = rangeAmounts(r, 50)
    expect(x).toBeCloseTo(10)
    expect(y).toBeCloseTo(30_000)
    expect(rangeAmounts(r, 80)).toEqual([0, 60_000])
    expect(activeLiquidity([r], 50)).toBe(3000)
    expect(activeLiquidity([r], 60)).toBe(0)
  })
  it('swaps across a gap', () => {
    const above = { liquidity: 3920, sa: 70, sb: 80 }
    const s = rangeSwap([r, above], 50, 30_000 + 3920, false, 0)
    expect(s.price).toBeCloseTo(71 * 71)
    expect(s.out).toBeCloseTo(10 + 3920 / 70 - 3920 / 71)
    expect(rangeSwap([r], 50, 40_000, false, 0).used).toBeCloseTo(30_000)
  })
  it('is as efficient as 1 / (1 - r^-1/2) for a range price/r to price*r', () => {
    expect(efficiency(2000, 1000, 4000)).toBeCloseTo(1 / (1 - Math.SQRT1_2))
    expect(efficiency(5000, 1000, 4000)).toBeUndefined()
  })
})

describe('stable swap', () => {
  const r = e(1_000_000)
  it('solves 4A(x+y) + D = 4AD + D^3/4xy', () => {
    const x = 1_300_000, y = 708_000, amp = 100
    const d = Number(invariantD(e(x), e(y), BigInt(amp))) / 1e18
    expect((4 * amp * (x + y) + d) / (4 * amp * d + d ** 3 / (4 * x * y))).toBeCloseTo(1, 10)
    const other = Number(otherReserve(e(x), invariantD(e(x), e(y), 100n), 100n)) / 1e18
    expect(other).toBeCloseTo(y, 6)
  })
  it('is far flatter than x*y=k', () => {
    const out = Number(stableQuote(e(100_000), r, r, 100n, 0n)) / 1e18
    expect(out).toBeGreaterThan(99_900) // x*y=k gives 90,909
    expect(out).toBeLessThan(100_000)
    expect(stableQuote(e(100_000), r, r, 1000n, 0n)).toBeGreaterThan(stableQuote(e(100_000), r, r, 100n, 0n))
  })
})
