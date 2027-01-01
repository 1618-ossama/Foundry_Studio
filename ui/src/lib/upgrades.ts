/**
 * What network upgrades change, oldest first. The lists in *Node*, *Gas* and *Testing*, the size limits, the opcode table and
 * the prices in the debugger come from here, and the core reads the same file to know which rules a fork has to run under.
 * A property holds until a later upgrade has its own.
 */
import LIST from './upgrades.json'

export interface Upgrade {
  /** As Anvil, Forge and solc call it. */
  id: string
  /** As people call it, with what changed for validators. */
  name: string
  /** When it begins, in seconds, by chain. Given where releases of Foundry in use may not know it. */
  since?: Record<string, number>
  /** Compilers do not build for it yet, so code runs under its rules as it was built. */
  experimental?: boolean
  /** The largest code of a contract, and the largest init code, in bytes. */
  code?: number
  init?: number
  /** Gas for what stays on chain, which is counted apart: each byte of code, a storage slot, an account. */
  state?: { byte: number; slot: number; account: number }
  /** What an SSTORE did, by its price without what is for new state. No two upgrades use a number for different things. */
  writes?: Record<string, string>
  /** New and changed lines of the opcode table. */
  opcodes?: string[]
}

export const UPGRADES = LIST as Upgrade[]

/** By name, as Anvil writes it too. Between two upgrades, only the number of blobs changes. */
export const upgrade = (name?: string | null): Upgrade | undefined => {
  const id = name?.toLowerCase().replace(/^bpo\d+$/, 'osaka')
  return UPGRADES.find((u) => u.id === id)
}

/** What holds under the rules of `u`, or under the newest. */
export const holds = <K extends keyof Upgrade>(key: K, u: Upgrade = UPGRADES.at(-1)!): Upgrade[K] | undefined =>
  UPGRADES.slice(0, UPGRADES.indexOf(u) + 1).findLast((x) => x[key] !== undefined)?.[key]

const now = () => Date.now() / 1000
/** The rules in force on a chain at a time. Nothing for a chain without dates here. */
export function inForce(time: number, chain: number): Upgrade | undefined {
  const dated = UPGRADES.filter((u) => u.since?.[chain] !== undefined)
  return dated.findLast((u) => u.since![chain] <= time) ?? UPGRADES[UPGRADES.indexOf(dated[0]) - 1]
}
/** The rules in force on mainnet, and the upgrade that is to come there, if it has a date. */
export const today = (time = now()): Upgrade => inForce(time, 1)!
export const ahead = (time = now()): Upgrade | undefined => UPGRADES.find((u) => u.since && u.since[1] > time)

export const upgradeDate = (u: Upgrade, chain = 1) =>
  new Date(u.since![chain] * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

/** For a list to choose from, the newest first. */
export const CHOICES = [...UPGRADES].reverse().map((u) => ({ value: u.id, label: `${u.id} (${u.name})` }))

/** What it costs to store the code of a contract, and the part of that which is for new state. */
export function storing(size: number, u: Upgrade): [gas: number, forState: number] {
  const state = holds('state', u)
  return state ? [size * state.byte + 6 * Math.ceil(size / 32), size * state.byte] : [size * 200, 0]
}

/** What Forge is told about the version somebody chose: one that compilers do not know changes only the rules. */
export const forgeRules = (version: string): { evmVersion?: string; hardfork?: string } =>
  upgrade(version)?.experimental ? { hardfork: version.toLowerCase() } : { evmVersion: version }
