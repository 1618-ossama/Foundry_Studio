import { useEffect, useRef, useState } from 'react'
import { getBlock } from '../lib/chain'
import { errText } from '../lib/format'
import { useChainState, useStore } from '../store'
import type { RpcBlock } from '../types'

/**
 * The latest `limit` blocks, oldest first, refreshed whenever the chain may have changed.
 * Cached blocks are reused only while they are still the parent of the block above them;
 * numbers whose hash changed are reported in `reorged` for a few seconds.
 */
export function useBlocks(limit: number) {
  const url = useStore((s) => (s.node.running ? s.node.url : null))
  const chain = useChainState()
  const cache = useRef<{ url: string | null; blocks: RpcBlock[] }>({ url: null, blocks: [] })
  const [state, setState] = useState<{ blocks: RpcBlock[]; error?: string }>({ blocks: [] })
  const [reorged, setReorged] = useState<ReadonlySet<string>>(new Set())
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (cache.current.url !== url) {
      cache.current = { url, blocks: [] }
      setState({ blocks: [] })
    }
    if (!url) return
    let stale = false
    void (async () => {
      const old = new Map(cache.current.blocks.map((b) => [Number(b.number), b]))
      const tip = await getBlock('latest')
      if (!tip) return
      const got = [tip]
      const low = Math.max(0, Number(tip.number) - limit + 1)
      let next = Number(tip.number) - 1
      let step = 1
      while (next >= low && !stale) {
        const hit = old.get(next)
        if (hit && hit.hash === got[got.length - 1].parentHash) {
          got.push(hit)
          next--
          continue
        }
        const numbers = Array.from({ length: Math.min(step, next - low + 1) }, (_, i) => next - i)
        const fetched = await Promise.all(numbers.map((n) => getBlock(n)))
        if (fetched.some((b) => !b)) break
        got.push(...(fetched as RpcBlock[]))
        next -= numbers.length
        step = Math.min(step * 2, 16)
      }
      if (stale) return
      const blocks = got.reverse()
      const changed = blocks.filter((b) => old.has(Number(b.number)) && old.get(Number(b.number))!.hash !== b.hash).map((b) => b.hash)
      cache.current = { url, blocks }
      setState({ blocks })
      if (changed.length) setReorged(new Set(changed))
    })().catch((e) => !stale && setState({ blocks: cache.current.blocks, error: errText(e) }))
    return () => {
      stale = true
    }
  }, [url, chain, limit, attempt])

  useEffect(() => {
    if (!reorged.size) return
    const t = setTimeout(() => setReorged(new Set()), 8000)
    return () => clearTimeout(t)
  }, [reorged])

  return { ...state, reorged, retry: () => setAttempt((a) => a + 1) }
}
