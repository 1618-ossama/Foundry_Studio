export interface FnGas { calls: number; min: number; mean: number; median: number; max: number }
import { keccak256, toHex } from 'viem'
import { holds, today, upgrade } from '../lib/upgrades'
export interface GasContract { contract: string; deployment: { gas: number; size: number }; functions: Record<string, FnGas> }
export type Metric = 'mean' | 'median' | 'min' | 'max'
export interface Conditions { optimizerRuns?: number; viaIr?: boolean; evmVersion?: string; /** Rules to run under, with the code as the project builds it. */ hardfork?: string; matchContract?: string }
export interface Measurement {
  at: number
  conditions: Conditions
  data: GasContract[]
  /** The version of the Forge that measured. Baselines saved by earlier releases of the app lack it. */
  forge?: string
}
export interface Baseline extends Measurement { name: string; /** From a time when projects with long, similar paths shared their baselines: it may be another's. */ unsure?: boolean }

/** The largest contract under the rules of a measurement, or of mainnet if it says nothing of them. */
export const codeLimit = (c: Conditions) => holds('code', upgrade(c.hardfork ?? c.evmVersion) ?? today())!

export const contractName = (id: string) => id.slice(id.lastIndexOf(':') + 1)

/** The store takes short keys of plain characters. A long path is told from others that begin alike by its hash. */
export function storeKey(project: string): string {
  const key = plainKey(project)
  return key.length > 64 ? `${key.slice(0, 47)}-${keccak256(toHex(project)).slice(2, 18)}` : key
}
const plainKey = (project: string) => `gas-${project.replace(/[^a-zA-Z0-9_-]/g, '-')}`
/** Where baselines were kept before: cut off, so that projects with long paths could share them. */
export const oldStoreKey = (project: string) => plainKey(project).slice(0, 64)

export const describeConditions = (c: Conditions) =>
  [c.optimizerRuns === undefined ? 'project optimizer' : `optimizer ${c.optimizerRuns.toLocaleString('en-US')} runs`, c.viaIr && 'via-IR', c.evmVersion, c.hardfork && `the rules of ${c.hardfork}`, c.matchContract && `tests ${c.matchContract}`]
    .filter(Boolean).join(', ')

export interface Delta { contract: string; item: string; before: number; after: number; delta: number }
/** Per-function and deployment differences, largest first. Items present on only one side are skipped. */
export function compare(before: GasContract[], after: GasContract[], metric: Metric): Delta[] {
  const out: Delta[] = []
  for (const b of after) {
    const a = before.find((x) => x.contract === b.contract)
    if (!a) continue
    const add = (item: string, x: number, y: number) => out.push({ contract: b.contract, item, before: x, after: y, delta: y - x })
    for (const [fn, g] of Object.entries(b.functions)) if (a.functions[fn]) add(fn, a.functions[fn][metric], g[metric])
    add('deployment gas', a.deployment.gas, b.deployment.gas)
    add('deployed size (bytes)', a.deployment.size, b.deployment.size)
  }
  return out.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))
}

const releaseLine = (version?: string) => /\d+\.\d+/.exec(version ?? '')?.[0]
/**
 * Why a difference from `before` may come from Forge and not from the code. Releases meter and count
 * differently: 1.11 counts fuzz and invariant calls once, and 1.10 lost gas after vm.pauseGasMetering.
 */
export function otherForge(before: Measurement, now: Measurement): string | undefined {
  const then = releaseLine(before.forge), is = releaseLine(now.forge)
  // What has no version was measured by an app that was made for 1.10.
  if (!is || (then ?? '1.10') === is) return
  return `This baseline was ${then ? `measured with Forge ${then}` : 'saved without the version of Forge'}, the current measurement with ${is}. Releases count and meter gas differently, so some differences may not come from your code. Save a new baseline.`
}

/**
 * Forge 1.10 and 1.11 count a deployment since Glamsterdam in a way of their own: without the gas for the account, and
 * with the minimum price of the calldata in full, also where that is not what has to be paid. So it is with much calldata.
 */
export function roughly({ conditions, forge }: Measurement): string | undefined {
  const rules = upgrade(conditions.hardfork), line = releaseLine(forge)
  if (!rules || !holds('state', rules) || !/^1\.1[01]$/.test(line ?? '')) return
  return `Forge ${line} is not exact under these rules for deployments, and for calls with much calldata. The receipt on a local node is.`
}

export const percent = (from: number, to: number) => (from ? ((to - from) / from) * 100 : 0)

/** Contracts that share at least one function signature with another, the closest relatives first. */
export function related(data: GasContract[]): string[] {
  const score = (c: GasContract) =>
    data.reduce((n, o) => {
      if (o === c) return n
      const shared = Object.keys(c.functions).filter((f) => f in o.functions).length
      // Overlap relative to both interfaces, so true alternatives outrank contracts sharing one getter.
      return n + (shared * shared) / (Object.keys(c.functions).length * Object.keys(o.functions).length)
    }, 0)
  return data.map((c) => [c.contract, score(c)] as const).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).map(([id]) => id)
}

/** The best-related contract and everything sharing all of its signatures' family, up to `max`. */
export function defaultSelection(data: GasContract[], max = 5): string[] {
  const ids = related(data)
  const first = data.find((c) => c.contract === ids[0])
  if (!first) return []
  const fns = Object.keys(first.functions)
  return ids.filter((id) => {
    const other = Object.keys(data.find((c) => c.contract === id)!.functions)
    return other.filter((f) => fns.includes(f)).length * 2 > Math.max(fns.length, other.length)
  }).slice(0, max)
}

export const sharedFunctions = (chosen: GasContract[]) =>
  [...new Set(chosen.flatMap((c) => Object.keys(c.functions)))].filter((f) => chosen.filter((c) => f in c.functions).length > 1)
