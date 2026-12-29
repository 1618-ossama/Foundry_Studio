// What the Ethereum experiments share.
import type { ReactNode } from 'react'
import { toHex, type Hex } from 'viem'
import { Badge } from '../components/ui'
import { rpc } from '../lib/chain'
import { get } from '../store'
import type { RpcBlock } from '../types'

export const Wrap = ({ children }: { children: ReactNode }) => <code className="learn-wrap">{children}</code>
export const Verdict = ({ ok, yes, no }: { ok: boolean; yes: string; no: string }) => <Badge tone={ok ? 'good' : 'critical'}>{ok ? yes : no}</Badge>

export const GWEI = 1_000_000_000n
export const gwei = (wei: bigint | string) => `${(Number(BigInt(wei)) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 4 })} gwei`
export const wei = (v: bigint) => `${v.toLocaleString('en-US')} wei`

export type Block = RpcBlock & { stateRoot: Hex; miner: Hex; logsBloom: Hex; baseFeePerGas: Hex; blobGasUsed?: Hex; excessBlobGas?: Hex }
export const latestBlock = async () => (await rpc<Block>('eth_getBlockByNumber', 'latest', false))!
export const blockAt = async (n: bigint) => (await rpc<Block>('eth_getBlockByNumber', toHex(n), false))!
/** The base fee the node will give its next block. */
export const nextFee = async () => BigInt((await rpc<{ baseFeePerGas: Hex[] }>('eth_feeHistory', '0x1', 'latest', [])).baseFeePerGas[1])
export const poolSize = async () => Number((await rpc<{ pending: Hex }>('txpool_status')).pending)

export interface NodeInfo {
  hardFork: string
  forkConfig: { forkUrl: string | null }
  blobParams: { targetBlobCount: number; maxBlobCount: number; updateFraction: Hex; minBlobFee: Hex; maxBlobsPerTx: number; blobBaseCost: number }
}
export const nodeInfo = () => rpc<NodeInfo>('anvil_nodeInfo')

export function signer(i = 0): Hex {
  const a = get().accounts[i]
  if (!a) throw new Error('This experiment needs more unlocked accounts. Start a local Anvil node.')
  return a
}

/** Experiments that hold blocks back need a node that mines on demand, and an empty pool. */
export async function requireIdleAutomine() {
  if (!(await rpc<boolean>('anvil_getAutomine'))) throw new Error('This node does not mine a block for each transaction. Restart Anvil without a block time to run this experiment.')
  if (await poolSize()) throw new Error('Transactions are already waiting in the node. Mine a block from the Node panel, then run this again.')
}
export const setAutomine = (on: boolean) => rpc('evm_setAutomine', on)
export const mine = () => rpc('evm_mine')
