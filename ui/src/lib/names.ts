// Two deployments of one contract get one name. Where that happens, the name alone does not say which.
import { short } from './format'

type Names = Record<string, { name: string }>

/** Since Glamsterdam, every transfer of ETH to another account is an event of this address. */
export const ETH_EVENTS = '0xfffffffffffffffffffffffffffffffffffffffe'
/** Addresses that are the same on every chain, and Forge's for cheatcodes. */
export const FIXED: Names = {
  [ETH_EVENTS]: { name: 'ETH' },
  '0x4e59b44847b379578588920ca78fbf26c0b4956c': { name: 'CREATE2 factory' },
  '0x0000000000000000000000000000000000000100': { name: 'precompile 256' },
  '0x7109709ecfa91a80626ff3989d68f67f5b1dd12d': { name: 'vm' },
}

const counts = new WeakMap<Names, Map<string, number>>()

/** Whether another address goes by the same name as this one. */
export function ambiguous(labels: Names, address: string): boolean {
  const name = labels[address.toLowerCase()]?.name
  if (name === undefined) return false
  let of = counts.get(labels)
  if (!of) {
    of = new Map()
    for (const l of Object.values(labels)) of.set(l.name, (of.get(l.name) ?? 0) + 1)
    counts.set(labels, of)
  }
  return of.get(name)! > 1
}

/** The name of an address as text, with the short address beside it where needed. */
export function nameOf(labels: Names, address: string): string | undefined {
  const name = (labels[address.toLowerCase()] ?? FIXED[address.toLowerCase()])?.name
  return name !== undefined && ambiguous(labels, address) ? `${name} ${short(address)}` : name
}
