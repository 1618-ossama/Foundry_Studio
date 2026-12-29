// The arithmetic of samples/defi-lab mirrored in bigint, so it can preview results and be checked
// against the contracts.
export const WAD = 10n ** 18n
export const FEE_BPS = 30n
export const LTV = (WAD * 75n) / 100n
export const THRESHOLD = (WAD * 80n) / 100n
export const BONUS = (WAD * 105n) / 100n

/** Wei-sized leftovers of a full liquidation count as no collateral. */
export const isDust = (collateral: bigint) => collateral < 10n ** 12n

export const min = (a: bigint, b: bigint) => (a < b ? a : b)

export function quote(amountIn: bigint, reserveIn: bigint, reserveOut: bigint, feeBps = FEE_BPS): bigint {
  const net = amountIn * (10_000n - feeBps)
  const den = reserveIn * 10_000n + net
  return den === 0n ? 0n : (net * reserveOut) / den
}

export const fee = (amountIn: bigint) => (amountIn * FEE_BPS) / 10_000n

/** Fraction lost to moving along the curve, fee excluded. */
export function priceImpact(amountIn: bigint, reserveIn: bigint): number {
  const net = amountIn * (10_000n - FEE_BPS)
  const den = reserveIn * 10_000n + net
  return den === 0n ? 0 : Number((net * 1_000_000n) / den) / 1e6
}

export const withSlippage = (out: bigint, percent: number) => (out * BigInt(Math.round((100 - percent) * 100))) / 10_000n

/** token1 per token0, as Amm.spotPrice. */
export const spot = (reserve0: bigint, reserve1: bigint) => (reserve0 === 0n ? 0n : (reserve1 * WAD) / reserve0)

/** Loss of an LP position against holding, from a price move alone (no fees). Zero or negative. */
export const divergenceLoss = (priceRatio: number) => (2 * Math.sqrt(priceRatio)) / (1 + priceRatio) - 1

/** Value in token1 of token amounts at a price. */
export const valueAt = (amount0: bigint, amount1: bigint, price: bigint) => (amount0 * price) / WAD + amount1

/** undefined means no debt, so no liquidation is possible. */
export function healthFactor(collateral: bigint, debt: bigint, price: bigint): bigint | undefined {
  return debt === 0n ? undefined : (((collateral * price) / WAD) * THRESHOLD) / debt
}

export const loanToValue = (collateral: bigint, debt: bigint, price: bigint): number => {
  const value = (collateral * price) / WAD
  return value === 0n ? (debt === 0n ? 0 : Infinity) : Number((debt * 1_000_000n) / value) / 1e6
}

/** Oracle price below which the position can be liquidated. */
export const liquidationPrice = (collateral: bigint, debt: bigint): bigint | undefined =>
  collateral === 0n || debt === 0n ? undefined : (debt * WAD * WAD) / (collateral * THRESHOLD)

export interface Liquidation { repay: bigint; seized: bigint; bonus: bigint; shortfall: bigint }
/**
 * The most a rational liquidator repays: the whole debt, or only what the collateral covers with the bonus.
 * `bonus` is in debt units; `shortfall` is the debt left with nothing behind it.
 */
export function liquidation(collateral: bigint, debt: bigint, price: bigint): Liquidation {
  const covered = (((collateral * price) / WAD) * WAD) / BONUS
  const repay = min(debt, covered)
  const seized = min((repay * BONUS) / price, collateral)
  return { repay, seized, bonus: (seized * price) / WAD - repay, shortfall: debt - repay }
}

/** mulberry32: small, seeded, repeatable. Returns floats in [0, 1). */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
