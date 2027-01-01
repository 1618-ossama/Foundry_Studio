import type { Abi, Hex } from 'viem'

export type Json = any
export type { Hex }

export interface StorageVar { label: string; slot: string; offset: number; type: string }
export interface StorageType { encoding: string; label: string; numberOfBytes: string; key?: string; value?: string; base?: string; members?: StorageVar[] }
export interface StorageLayout { storage: StorageVar[]; types: Record<string, StorageType> | null }

export interface Contract {
  name: string
  source: string
  /** Of a compiled contract of the project: another one as soon as anything about it is different. */
  key?: string
  /** Compiler run it came from; gives meaning to the file indices in `sourceMap`. */
  build?: string
  kind?: string | null
  test?: boolean
  abi: Abi
  bytecode: Hex
  deployedBytecode: Hex
  sourceMap: string
  /** Of `bytecode`, which runs once, as the constructor. */
  creationSourceMap?: string
  /** Where `bytecode` waits for the address of a library. */
  linkReferences?: Record<string, Record<string, { start: number; length: number }[]>> | null
  immutables: Record<string, { start: number; length: number }[]> | null
  storageLayout?: StorageLayout | null
  /** Built-in lab contract rather than one from the open project. */
  lab?: boolean
  /** An imported experiment's contract brings its sources, by the compiler's file index. */
  embedded?: { files: Record<string, string>; edits: Record<string, { start: number; end: number; len: number }[]>; text: Record<string, string> }
}

export interface StructLog {
  pc: number
  op: string
  gas: number
  gasCost: number
  /** Since Glamsterdam, what the step pays for new state, or gets back for it. Left out where it is zero. Of a call, Anvil 1.10 gives that of the callee too. */
  stateGasCost?: number
  /** Gas that the transaction has apart for new state, as its limit is above what code may use. */
  stateGasReservoir?: number
  depth: number
  stack: Hex[]
  memory?: Hex[]
  storage?: Record<Hex, Hex>
  error?: string
  /** A trace too long to show whole: steps left out before this one. */
  gap?: number
  /** Gas used before this step, where the steps shown do not add up to it. */
  usedBefore?: number
  /** For a call kept from the left-out part: the gas its callee started with, what the transaction had apart then, and what the caller had left meanwhile. */
  entered?: number
  apart?: number
  kept?: number
}
export interface Trace { gas: number; failed: boolean; returnValue: Hex; structLogs: StructLog[] }

export interface CallFrame {
  type: string
  from: Hex
  to?: Hex
  value?: Hex
  gas: Hex
  gasUsed: Hex
  input: Hex
  output?: Hex
  error?: string
  revertReason?: string
  calls?: CallFrame[]
  logs?: { address: Hex; topics: Hex[]; data: Hex; position?: Hex }[]
}

export interface TxRequest { from: Hex; to?: Hex; data?: Hex; value?: Hex; gas?: Hex }
/** What a transaction also says, and what changes its gas or what it sees: fees, and lists of its own. */
export interface TxTerms { gasPrice?: Hex; maxFeePerGas?: Hex; maxPriorityFeePerGas?: Hex; accessList?: unknown[]; authorizationList?: unknown[] }

export interface RpcTx extends TxTerms { hash: Hex; from: Hex; to: Hex | null; input: Hex; value: Hex; nonce: Hex; gas: Hex; blockNumber: Hex | null; transactionIndex: Hex | null; type: Hex; r?: Hex; s?: Hex; yParity?: Hex; v?: Hex }
export interface RpcBlock { number: Hex; hash: Hex; parentHash: Hex; timestamp: Hex; gasUsed: Hex; gasLimit: Hex; baseFeePerGas?: Hex; miner: Hex; stateRoot: Hex; transactions: RpcTx[]; /** Since Glamsterdam. */ slotNumber?: Hex; blockAccessListHash?: Hex }
export interface RpcLog { address: Hex; topics: Hex[]; data: Hex; logIndex: Hex }
export interface RpcReceipt { status: Hex; gasUsed: Hex; cumulativeGasUsed: Hex; effectiveGasPrice: Hex; contractAddress: Hex | null; logs: RpcLog[]; blockNumber: Hex; blockHash: Hex; transactionHash: Hex }
