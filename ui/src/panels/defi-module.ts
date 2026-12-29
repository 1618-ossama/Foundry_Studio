// A model that adds its own contracts on top of the lab (flash loan, vault, ...). Its state lives
// outside React, so it survives the panel being closed, and is dropped with the lab or the contracts.
import { useEffect } from 'react'
import type { Hex } from 'viem'
import { create } from 'zustand'
import { rpc, type Deployed } from '../lib/chain'
import { errText } from '../lib/format'
import { useChainState } from '../store'
import { exclusive, need, useDefi, type Lab } from './defi-lab'

interface ModuleState<C, D, H> { lab: Lab | null; c: C | null; code: Hex; data: D | null; history: { block: number; value: H }[]; failed: string | null }

export function defineModule<C extends { main: Deployed }, D, H, P>(spec: {
  name: string
  deploy: (lab: Lab, params: P) => Promise<C>
  read: (c: C, lab: Lab) => Promise<D>
  /** What one history entry keeps of the data. */
  point: (data: D) => H
}) {
  const store = create<ModuleState<C, D, H>>(() => ({ lab: null, c: null, code: '0x', data: null, history: [], failed: null }))
  let sequence = 0
  const current = () => {
    const s = store.getState()
    return s.c && s.lab === useDefi.getState().lab ? s : null
  }
  const codeAt = (address: Hex) => rpc<Hex>('eth_getCode', address, 'latest')

  async function refresh() {
    const s = current()
    if (!s) return
    const mine = ++sequence
    try {
      const [code, block] = await Promise.all([codeAt(s.c!.main.address), rpc<Hex>('eth_blockNumber')])
      if (mine !== sequence || current()?.c !== s.c) return
      // A snapshot revert can take the model's contracts away while the lab itself survives.
      if (code !== s.code) return store.setState({ c: null, data: null, history: [] })
      const data = await spec.read(s.c!, s.lab!)
      if (mine !== sequence || current()?.c !== s.c) return
      store.setState((now) => ({ data, failed: null, history: now.history.filter((h) => h.block <= Number(block)) }))
    } catch (e) {
      if (mine === sequence) store.setState({ failed: errText(e) })
    }
  }

  async function record() {
    const s = current()
    if (!s) return
    const [data, block] = await Promise.all([spec.read(s.c!, s.lab!), rpc<Hex>('eth_blockNumber')])
    store.setState((now) => ({ data, failed: null, history: [...now.history, { block: Number(block), value: spec.point(data) }] }))
  }

  async function install(params: P) {
    const lab = need()
    store.setState({ c: null, data: null, history: [], failed: null })
    const c = await spec.deploy(lab, params)
    store.setState({ lab, c, code: await codeAt(c.main.address) })
    await record()
    return { c, lab, record }
  }

  return {
    use() {
      const lab = useDefi((s) => s.lab)
      const busy = useDefi((s) => s.busy)
      const chain = useChainState()
      const s = store()
      useEffect(() => {
        if (!busy) void refresh()
      }, [chain, lab, busy])
      const mine = s.lab === lab
      return { c: mine ? s.c : null, data: mine ? s.data : null, history: mine ? s.history : [], failed: mine ? s.failed : null }
    },
    deploy: (params: P) => exclusive(`Deploying the ${spec.name}`, async () => void (await install(params))),
    /** Deploys afresh and then plays out a sequence of transactions on the new contracts. */
    scenario: <T>(label: string, params: P, f: (c: C, lab: Lab, record: () => Promise<void>) => Promise<T>) =>
      exclusive(label, async () => {
        const m = await install(params)
        return f(m.c, m.lab, m.record)
      }),
    run: <T>(label: string, f: (c: C, lab: Lab) => Promise<T>) =>
      exclusive(label, async () => {
        const s = current()
        if (!s) throw new Error(`Deploy the ${spec.name} first.`)
        const result = await f(s.c!, s.lab!)
        await record()
        return result
      }),
  }
}
