// The project's compiled contracts. The core sends only what the page does not have, as hardly any of them change
// from one build to the next, and those that stay the same stay the same objects.
import type { Contract } from '../types'
import type { Edit } from './evm'

/** What one run of the compiler called its source files, and what Forge had changed in them before. */
export interface Build { files: Record<string, string>; edits: Record<string, Edit[]> }
/**
 * `contracts` has each once. `others` is what some of them were compiled to besides, by another compiler or with settings
 * that are only for some files: what runs on a chain can be either. `builds` by `Contract.build`. `cheatcodes` is
 * forge-std's `Vm` interface, to decode such calls in test traces.
 */
export interface Built { contracts: Contract[]; others: Contract[]; builds: Record<string, Build>; cheatcodes: Contract | null }
/** As it arrives: for what the page has there is only the key, or nothing beside the name of a run. */
export interface Sent { contracts: (string | Contract)[]; others: (string | Contract)[]; builds: Record<string, Build | null>; cheatcodes: string | Contract | null }

const all = (b: Built) => [...b.contracts, ...b.others, ...(b.cheatcodes ? [b.cheatcodes] : [])]
export const have = (b: Built) => ({ contracts: all(b).flatMap((c) => c.key ?? []), builds: Object.keys(b.builds) })

/** What was sent, completed from what the page had when it asked. Where nothing has changed, the lists are the same, too. */
export function completed(sent: Sent, had: Built): Built {
  const known = new Map(all(had).map((c) => [c.key, c]))
  const one = (c: string | Contract) => {
    const found = typeof c === 'string' ? known.get(c) : c
    if (!found) throw new Error('The list of contracts is not complete. Build again.')
    return found
  }
  const list = (now: (string | Contract)[], before: Contract[]) => {
    const all = now.map(one)
    return all.length === before.length && all.every((c, i) => c === before[i]) ? before : all
  }
  const ids = Object.keys(sent.builds)
  const builds = Object.fromEntries(ids.map((id) => [id, sent.builds[id] ?? had.builds[id]]))
  return {
    contracts: list(sent.contracts, had.contracts),
    others: list(sent.others, had.others),
    builds: ids.length === Object.keys(had.builds).length && ids.every((id) => builds[id] === had.builds[id]) ? had.builds : builds,
    cheatcodes: sent.cheatcodes ? one(sent.cheatcodes) : null,
  }
}
