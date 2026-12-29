import { createContext, useContext, useMemo } from 'react'
import { reloadPlugins, usePlugins } from '../plugins/registry'
import { useStore, type Label } from '../store'

/** `plugin` marks a name that a plugin's decoder supplied. */
export type Labels = Record<string, Label & { plugin?: string }>

if (typeof window !== 'undefined') void reloadPlugins()

/**
 * Names for addresses that are not on the connected chain, such as those in a test trace. Inside a
 * scope they replace the live labels, so neither set leaks into the other.
 */
export const LabelScope = createContext<Labels | null>(null)
export function useLabels(): Labels {
  const live = useStore((s) => s.labels)
  const known = useContext(LabelScope) ?? live
  const extra = usePlugins((s) => s.decoded.labels)
  // A plugin only names what nothing else has named.
  // Without plugin names the same object is handed out to all, which `ambiguous` counts only once.
  return useMemo(() => (Object.keys(extra).length ? { ...extra, ...known } : known), [extra, known])
}
