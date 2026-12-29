// The two fee markets of a block, in the integer arithmetic the protocol uses.

/** EIP-1559: the base fee of the block after a parent. */
export function nextBaseFee(baseFee: bigint, gasUsed: bigint, gasLimit: bigint): bigint {
  const target = gasLimit / 2n // elasticity multiplier 2
  if (gasUsed === target) return baseFee
  if (gasUsed > target) {
    const delta = (baseFee * (gasUsed - target)) / target / 8n
    return baseFee + (delta > 1n ? delta : 1n)
  }
  return baseFee - (baseFee * (target - gasUsed)) / target / 8n
}

/** `fake_exponential` of EIP-4844: factor * e^(numerator / denominator), by a Taylor series. */
export function fakeExponential(factor: bigint, numerator: bigint, denominator: bigint): bigint {
  let output = 0n
  let term = factor * denominator
  for (let i = 1n; term > 0n; i++) {
    output += term
    term = (term * numerator) / (denominator * i)
  }
  return output / denominator
}

export const GAS_PER_BLOB = 131_072n

/** As the node reports them: they differ between hardforks. */
export interface BlobParams { target: bigint; max: bigint; fraction: bigint; minFee: bigint; /** EIP-7918, from Osaka on. 0: no reserve price. */ baseCost: bigint }

export const blobBaseFee = (excess: bigint, p: Pick<BlobParams, 'fraction' | 'minFee'>) => fakeExponential(p.minFee, excess, p.fraction)

/** The excess blob gas of the block after a parent (EIP-4844, with the reserve price of EIP-7918). */
export function nextExcessBlobGas(parent: { excess: bigint; used: bigint; baseFee: bigint }, p: BlobParams): bigint {
  const target = p.target * GAS_PER_BLOB
  if (parent.excess + parent.used < target) return 0n
  if (p.baseCost * parent.baseFee > GAS_PER_BLOB * blobBaseFee(parent.excess, p)) return parent.excess + (parent.used * (p.max - p.target)) / p.max
  return parent.excess + parent.used - target
}
