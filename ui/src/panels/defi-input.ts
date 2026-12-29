import { parseAmount } from '../lib/abi'

/** A positive decimal token amount in wei, or undefined while the text is not one. */
export function parseAmountOr(text: string): bigint | undefined {
  try {
    const v = parseAmount(`${text.trim()} ether`)
    return v > 0n ? v : undefined
  } catch {
    return undefined
  }
}
export const percent = (fraction: number) => `${(fraction * 100).toFixed(Math.abs(fraction) < 0.001 && fraction !== 0 ? 3 : 2)}%`
