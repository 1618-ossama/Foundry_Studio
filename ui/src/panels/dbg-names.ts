import { useEffect, useState } from 'react'
import type { Hex } from 'viem'
import { identify } from '../lib/chain'
import { short } from '../lib/format'
import { nameOf } from '../lib/names'
import { useStore } from '../store'
import type { Contract } from '../types'
import type { TestRun } from './dbg-load'

/** Matches addresses to known artifacts; returns a lookup and a display-name function. */
export function useContracts(addresses: (Hex | null)[], test?: TestRun) {
  const live = useStore((s) => s.labels)
  const labels = test?.labels ?? live
  const count = useStore((s) => s.contracts.length)
  const [found, setFound] = useState<Record<string, Contract | undefined>>()
  const key = test ? '' : [...new Set(addresses.filter((a): a is Hex => !!a).map((a) => a.toLowerCase()))].sort().join(',')
  useEffect(() => {
    let live = true
    const list = key ? (key.split(',') as Hex[]) : []
    void Promise.all(list.map(async (a) => [a, await identify(a).catch(() => undefined)] as const)).then((all) => live && setFound(Object.fromEntries(all)))
    return () => void (live = false)
  }, [key, count])
  const contract = (a: Hex | null) => (a ? (test?.contracts ?? found)?.[a.toLowerCase()] : undefined)
  /** Without the address that tells namesakes apart, for where it is shown anyway. */
  const bare = (a: Hex | null): string => {
    if (!a) return 'new contract'
    const n = BigInt(a)
    if (n > 0n && n <= 0x11n) return `precompile ${n}`
    return labels[a.toLowerCase()]?.name ?? contract(a)?.name ?? short(a)
  }
  const name = (a: Hex | null) => (a && nameOf(labels, a)) || bare(a)
  return { contract, name, bare, /** Nothing until it has been looked up; another object only when it has been again. */ known: test?.contracts ?? found }
}
