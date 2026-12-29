import { describe, expect, it } from 'vitest'
import { divergenceLoss, healthFactor, liquidation, liquidationPrice, loanToValue, priceImpact, quote, rng, spot, WAD, withSlippage } from './defi-model'

const e = (n: number) => BigInt(n) * WAD

describe('amm', () => {
  it('quotes like Amm.quote', () => {
    expect(quote(e(1), e(100), e(200_000))).toBe((e(1) * 9970n * e(200_000)) / (e(100) * 10_000n + e(1) * 9970n))
    expect(quote(0n, e(100), e(200_000))).toBe(0n)
  })
  it('never decreases k', () => {
    const out = quote(e(10), e(100), e(200_000))
    expect((e(100) + e(10)) * (e(200_000) - out)).toBeGreaterThan(e(100) * e(200_000))
  })
  it('measures impact, price and slippage', () => {
    expect(priceImpact(e(100), e(100))).toBeCloseTo(0.4992, 3)
    expect(spot(e(100), e(200_000))).toBe(e(2000))
    expect(withSlippage(1000n, 0.5)).toBe(995n)
  })
  it('loses against holding when the price moves either way', () => {
    expect(divergenceLoss(1)).toBe(0)
    expect(divergenceLoss(4)).toBeCloseTo(-0.2)
    expect(divergenceLoss(0.25)).toBeCloseTo(-0.2)
  })
})

describe('lending', () => {
  it('computes health, LTV and the liquidation price', () => {
    expect(healthFactor(e(10), e(14_000), e(2000))).toBe((e(16_000) * WAD) / e(14_000))
    expect(healthFactor(e(10), 0n, e(2000))).toBeUndefined()
    expect(loanToValue(e(10), e(14_000), e(2000))).toBeCloseTo(0.7)
    expect(liquidationPrice(e(10), e(14_000))).toBe(e(1750))
  })
  it('repays everything while the collateral covers the bonus', () => {
    const l = liquidation(e(10), e(14_000), e(1700))
    expect(l.repay).toBe(e(14_000))
    expect(l.shortfall).toBe(0n)
    expect(Number(l.bonus / WAD)).toBe(699) // 5% of 14,000, floored
  })
  it('leaves bad debt when it does not', () => {
    const l = liquidation(e(10), e(14_000), e(1000))
    expect(l.shortfall).toBeGreaterThan(e(4000))
    expect(e(10) - l.seized).toBeLessThan(10n)
  })
})

it('rng is repeatable', () => {
  const a = rng(7), b = rng(7)
  expect([a(), a(), a()]).toEqual([b(), b(), b()])
})
