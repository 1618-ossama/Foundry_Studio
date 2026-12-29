// The arithmetic of the flash loan, vault, range and stable-swap contracts in samples/defi-lab,
// mirrored so the panel can preview results and draw curves. Bigint mirrors are wei-exact.
import { quote, WAD } from './defi-model'

// ---- flash loan arbitrage ----

export const FLASH_FEE_BPS = 9n
export const flashFee = (amount: bigint) => (amount * FLASH_FEE_BPS + 9999n) / 10_000n

export interface Reserves { weth: bigint; usd: bigint }
/** Borrow USD, buy WETH in `buy`, sell it in `sell`, repay. Negative: the loan cannot be repaid. */
export const arbProfit = (amount: bigint, buy: Reserves, sell: Reserves) =>
  quote(quote(amount, buy.usd, buy.weth), sell.weth, sell.usd) - amount - flashFee(amount)

/**
 * The borrow size with the largest profit, in whole USD; 0 if the gap does not cover the fees.
 * The two swaps compose to x*n / (d + x*m), whose slope equals 1 + fee at (sqrt(n*d/(1+fee)) - d) / m.
 */
export function bestArb(buy: Reserves, sell: Reserves): number {
  const [wa, ua, wb, ub] = [buy.weth, buy.usd, sell.weth, sell.usd].map((v) => Number(v) / 1e18)
  const g = 0.997
  const n = g * g * wa * ub, d = wb * ua, m = g * wb + g * g * wa
  return Math.max(0, (Math.sqrt((n * d) / 1.0009) - d) / m) || 0
}

// ---- vault ----

/** `offset` null is the naive vault, a number the one with 10^offset virtual shares. */
const virtual = (offset: number | null): [bigint, bigint] => (offset === null ? [0n, 0n] : [10n ** BigInt(offset), 1n])
export const shareUnit = (offset: number | null) => WAD * 10n ** BigInt(offset ?? 0)

export function toShares(assets: bigint, supply: bigint, total: bigint, offset: number | null): bigint {
  const [vs, va] = virtual(offset)
  return supply + vs === 0n ? assets : (assets * (supply + vs)) / (total + va)
}
export function toAssets(shares: bigint, supply: bigint, total: bigint, offset: number | null): bigint {
  const [vs, va] = virtual(offset)
  return supply + vs === 0n ? shares : (shares * (total + va)) / (supply + vs)
}

/** One wei deposited, `donation` sent straight to the vault, then the victim deposits. */
export function inflationAttack(donation: bigint, deposit: bigint, offset: number | null) {
  const attacker = toShares(1n, 0n, 0n, offset)
  const victim = toShares(deposit, attacker, 1n + donation, offset)
  const total = 1n + donation + deposit
  const attackerGets = toAssets(attacker, attacker + victim, total, offset)
  return {
    attackerShares: attacker,
    victimShares: victim,
    attackerGets,
    profit: attackerGets - 1n - donation,
    /** What the victim's shares redeem for once the attacker has left. */
    victimValue: toAssets(victim, victim, total - attackerGets, offset),
  }
}

// ---- concentrated liquidity (floats, in whole tokens: for drawing) ----

export interface Range { liquidity: number; sa: number; sb: number }
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

/** Token0 and token1 held by a position at square-root price s. */
export function rangeAmounts({ liquidity, sa, sb }: Range, s: number): [number, number] {
  const c = clamp(s, sa, sb)
  return [liquidity * (1 / c - 1 / sb), liquidity * (c - sa)]
}

export const activeLiquidity = (ranges: Range[], s: number) => ranges.reduce((sum, r) => (r.sa <= s && s < r.sb ? sum + r.liquidity : sum), 0)

/** How many times less capital than a full-range position gives the same depth at price p. */
export function efficiency(price: number, low: number, high: number): number | undefined {
  if (!(price > low && price < high)) return undefined
  const s = Math.sqrt(price)
  return (2 * s) / (2 * s - Math.sqrt(low) - price / Math.sqrt(high))
}

/** As RangePool.swap. `down` sells token0. */
export function rangeSwap(ranges: Range[], s: number, amountIn: number, down: boolean, fee = 0.003) {
  const ends = ranges.flatMap((r) => [r.sa, r.sb])
  let left = amountIn, out = 0
  while (left > amountIn * 1e-12) {
    const beyond = ends.filter((e) => (down ? e < s : e > s))
    if (!beyond.length) break
    const target = down ? Math.max(...beyond) : Math.min(...beyond)
    const liquidity = ranges.reduce((sum, r) => ((down ? r.sa < s && s <= r.sb : r.sa <= s && s < r.sb) ? sum + r.liquidity : sum), 0)
    if (!liquidity) { s = target; continue }
    const gross = (down ? liquidity * (1 / target - 1 / s) : liquidity * (target - s)) / (1 - fee)
    const paid = Math.min(left, gross)
    const next = paid === gross ? target : down ? 1 / (1 / s + (paid * (1 - fee)) / liquidity) : s + (paid * (1 - fee)) / liquidity
    out += down ? liquidity * (s - next) : liquidity * (1 / s - 1 / next)
    left -= paid
    s = next
  }
  return { out, used: amountIn - left, price: s * s }
}

// ---- stable swap ----

export const STABLE_FEE_BPS = 4n
const near = (a: bigint, b: bigint) => (a > b ? a - b <= 1n : b - a <= 1n)

export function invariantD(x: bigint, y: bigint, amp: bigint): bigint {
  const sum = x + y
  if (sum === 0n) return 0n
  const ann = 4n * amp
  let d = sum
  for (let i = 0; i < 255; i++) {
    const dp = (((d * d) / (2n * x)) * d) / (2n * y)
    const previous = d
    d = ((ann * sum + 2n * dp) * d) / ((ann - 1n) * d + 3n * dp)
    if (near(d, previous)) return d
  }
  throw new Error('The stable-swap invariant did not converge.')
}

/** The other reserve that keeps D. */
export function otherReserve(x: bigint, d: bigint, amp: bigint): bigint {
  const ann = 4n * amp
  const c = (((d * d) / (2n * x)) * d) / (2n * ann)
  const b = x + d / ann
  let y = d
  for (let i = 0; i < 255; i++) {
    const previous = y
    y = (y * y + c) / (2n * y + b - d)
    if (near(y, previous)) return y
  }
  throw new Error('The stable-swap invariant did not converge.')
}

export function stableQuote(amountIn: bigint, reserveIn: bigint, reserveOut: bigint, amp: bigint, feeBps = STABLE_FEE_BPS): bigint {
  if (amountIn === 0n || reserveIn === 0n) return 0n
  const y = otherReserve(reserveIn + amountIn, invariantD(reserveIn, reserveOut, amp), amp)
  const out = reserveOut > y + 1n ? reserveOut - y - 1n : 0n
  return out - (out * feeBps) / 10_000n
}
