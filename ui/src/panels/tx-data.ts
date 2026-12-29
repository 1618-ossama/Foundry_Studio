import { useEffect, useRef, useState } from 'react'
import type { Hex } from 'viem'
import type { Labels } from '../components/labels'
import { candidates, decodeCallAt } from '../plugins/registry'
import { decodeRevert } from '../lib/abi'
import { callTree, getBlock, getTx, identify, rpc, stateDiff } from '../lib/chain'
import { errText } from '../lib/format'
import { useChainState, useStore } from '../store'
import type { CallFrame, RpcBlock, RpcReceipt, RpcTx } from '../types'

export type Diff = Awaited<ReturnType<typeof stateDiff>>
export interface TxData {
  tx: RpcTx
  receipt: RpcReceipt | null
  block: RpcBlock | null
  root?: CallFrame
  diff?: Diff
  /** Why the trace-based views are missing. */
  traceError?: string
}

export function framesOf(f: CallFrame): CallFrame[] {
  return [f, ...(f.calls ?? []).flatMap(framesOf)]
}

async function load(hash: Hex): Promise<TxData> {
  const [tx, receipt] = await Promise.all([getTx(hash), rpc<RpcReceipt | null>('eth_getTransactionReceipt', hash)])
  if (!tx) throw new Error('No transaction with this hash on the connected chain. It may have been dropped by a reorg, or belong to another node.')
  if (!receipt) return { tx, receipt, block: null }
  const block = await getBlock(receipt.blockNumber, false)
  let root: CallFrame | undefined, diff: Diff | undefined, traceError: string | undefined
  try {
    ;[root, diff] = await Promise.all([callTree(hash), stateDiff(hash)])
  } catch (e) {
    traceError = errText(e)
  }
  // Recognise every contract involved, so calls, events and storage decode by name.
  const addresses = [
    tx.to, receipt.contractAddress,
    ...receipt.logs.map((l) => l.address),
    ...(root ? framesOf(root).map((f) => f.to) : []),
    ...Object.keys(diff?.post ?? {}),
  ].filter(Boolean) as Hex[]
  await Promise.all([...new Set(addresses)].map((a) => identify(a).catch(() => undefined)))
  return { tx, receipt, block, root, diff, traceError }
}

/** Loads a transaction, and reloads it if the chain moves it (pending → mined, reorg). */
export function useTx(hash: Hex | null) {
  const chain = useChainState()
  const url = useStore((s) => s.node.url)
  const [state, setState] = useState<{ hash?: Hex; url?: string | null; data?: TxData; error?: string }>({})
  const loaded = useRef<string>('')
  useEffect(() => {
    if (!hash) return
    let stale = false
    void (async () => {
      const receipt = await rpc<RpcReceipt | null>('eth_getTransactionReceipt', hash)
      const key = `${url}:${hash}:${receipt?.blockHash}`
      if (receipt && loaded.current === key) return
      const data = await load(hash)
      if (stale) return
      loaded.current = key
      setState({ hash, url, data })
    })().catch((e) => {
      if (stale) return
      loaded.current = ''
      setState({ hash, url, error: errText(e) })
    })
    return () => {
      stale = true
    }
  }, [hash, url, chain])
  return state.hash === hash && state.url === url ? state : {}
}

export function revertReason({ root, tx, receipt }: TxData, labels: Labels): string | undefined {
  if (receipt?.status !== '0x0' || !root) return undefined
  const cs = candidates(root.to ?? tx.to ?? undefined, labels)
  return decodeRevert(root.output, cs) ?? root.revertReason ?? root.error ?? 'No revert data was returned'
}

export const decodedCall = (tx: RpcTx, labels: Labels) =>
  tx.to ? decodeCallAt(tx.to, tx.input, labels) : undefined

export async function latestTx(): Promise<Hex | undefined> {
  const tip = await getBlock('latest', false)
  for (let n = Number(tip!.number); n >= 0 && n > Number(tip!.number) - 200; n--) {
    const b = await getBlock(n, false)
    const txs = b?.transactions as unknown as Hex[] | undefined
    if (txs?.length) return txs[txs.length - 1]
  }
}
