// Two deployments of one contract get one name. Where that happens, the name alone does not say which.
import { short } from './format'

type Names = Record<string, { name: string }>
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
  const name = labels[address.toLowerCase()]?.name
  return name !== undefined && ambiguous(labels, address) ? `${name} ${short(address)}` : name
}
