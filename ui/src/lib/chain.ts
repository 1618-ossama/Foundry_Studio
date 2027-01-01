import { encodeDeployData, encodeFunctionData, decodeFunctionResult, toHex, type Abi, type Hex } from 'viem'
import { BackendError, call, type Consent } from '../backend'
import { chainChanged, get, labelAddress, shared } from '../store'
import type { CallFrame, Contract, RpcBlock, RpcReceipt, RpcTx, Trace, TxRequest, TxTerms } from '../types'
import { decodeRevert } from './abi'
import { analyzeTrace, codeMatches } from './evm'
import { int } from './format'
import { OPCODES } from './opcodes'
import { addressIn, BEACON, IMPLEMENTATION } from './proxy'
import { holds } from './upgrades'
import { changesUnmined } from './unmined'

export async function rpc<T = any>(method: string, ...params: unknown[]) {
  const result = await call<T>('rpc.call', { method, params })
  if (changesUnmined(method)) chainChanged()
  return result
}
/** Runs cast or forge. `cast rpc anvil_setBalance …` changes the node in a way that mines nothing. */
export async function runTool<T = { code: number; stdout: string; stderr: string }>(tool: string, args: string[]) {
  try {
    return await call<T>('tool.run', { tool, args })
  } finally {
    if (tool === 'cast' && args.some(changesUnmined)) chainChanged()
  }
}

let starting: Promise<unknown> | undefined
/** Starts a default Anvil if nothing is running, so labs work with one click. Only for user actions. */
export async function ensureNode() {
  // Several panels may ask at once; a second start would replace the first one's node.
  if (!get().node.running) await (starting ??= call('anvil.start', {}).finally(() => (starting = undefined)))
  for (let i = 0; i < 100 && !get().accounts.length; i++) await new Promise((r) => setTimeout(r, 50))
  if (!get().accounts.length) throw new Error('The connected node exposes no unlocked accounts. Use a local Anvil node for this.')
}

export class RevertError extends Error {
  data?: Hex
  hash?: Hex
  constructor(message: string, data?: Hex, hash?: Hex) {
    super(message)
    this.data = data
    this.hash = hash
  }
}

/** Decodes revert data against the callee first, then every known ABI. */
function asRevert(e: unknown, c?: Contract): never {
  if (e instanceof BackendError && e.kind === 'rpc') {
    const data = typeof e.data === 'string' && e.data.startsWith('0x') ? (e.data as Hex) : undefined
    const reason = decodeRevert(data, c ? [c, ...shared.known()] : shared.known())
    if (reason) throw new RevertError(`Reverted: ${reason}`, data)
  }
  throw e
}

export async function receiptOf(hash: Hex, tries = 100): Promise<RpcReceipt> {
  for (let i = 0; i < tries; i++) {
    const r = await rpc<RpcReceipt | null>('eth_getTransactionReceipt', hash)
    if (r) return r
    await new Promise((res) => setTimeout(res, 100))
  }
  throw new Error('Transaction is still pending. Automine may be off: mine a block from the Node panel.')
}

/**
 * What a transaction needs, and half as much again for state that moves before it is mined, such as time-based interest.
 * Not more than a block holds: since Glamsterdam, deploying a contract can take most of one.
 */
async function enoughGas(tx: TxRequest): Promise<Hex> {
  const limit = getBlock('latest', false).then((b) => BigInt(b!.gasLimit)).catch(() => undefined)
  const need = BigInt(await rpc<Hex>('eth_estimateGas', tx).catch(async (e) => {
    const most = await limit
    if (!most || !/exceeds allowance/i.test(String(e?.message))) throw e
    const why = tx.to ? '' : ` Since Glamsterdam, each byte of a contract's code takes ${int(holds('state')!.byte)} gas.`
    throw new Error(`This needs more than the ${int(most)} gas of a whole block of this node.${why} Start one with a higher block gas limit in the Node panel.`)
  }))
  const most = await limit, room = (need * 3n) / 2n
  return toHex(most && room > most && need <= most ? most : room)
}

/**
 * Sends from an unlocked account and waits for the receipt. Reverts throw a decoded RevertError.
 * `force` mines the transaction even if it will fail, so the failure can be inspected on chain.
 */
export async function send(tx: TxRequest, opts: { contract?: Contract; force?: boolean; /** Already given, for this send. */ consent?: Consent } = {}): Promise<RpcReceipt> {
  let hash: Hex
  try {
    // Estimating first reports a revert without mining it.
    const gas = tx.gas ?? (opts.force ? toHex(5_000_000) : await enoughGas(tx))
    hash = await call<Hex>('rpc.call', { method: 'eth_sendTransaction', params: [{ ...tx, gas }], ...opts.consent })
  } catch (e) {
    asRevert(e, opts.contract)
  }
  const receipt = await receiptOf(hash)
  if (receipt.status === '0x0' && !opts.force) {
    // Anvil mines reverting transactions, so the reason has to come from the trace.
    const output = (await callTree(hash).catch(() => undefined))?.output
    const reason = decodeRevert(output, opts.contract ? [opts.contract, ...shared.known()] : shared.known())
    throw new RevertError(reason ? `Reverted: ${reason}` : 'Transaction reverted', output, hash)
  }
  return receipt
}

export interface Deployed { address: Hex; contract: Contract; receipt: RpcReceipt }

export async function deploy(contract: Contract, args: unknown[] = [], from = get().accounts[0], opts: { value?: bigint; label?: string } = {}): Promise<Deployed> {
  if (!/^0x[0-9a-f]+$/i.test(contract.bytecode)) throw new Error(`${contract.name} cannot be deployed: it is abstract, an interface, or has unlinked libraries`)
  const data = encodeDeployData({ abi: contract.abi as Abi, bytecode: contract.bytecode, args })
  const receipt = await send({ from, data, value: opts.value ? toHex(opts.value) : undefined }, { contract })
  const address = receipt.contractAddress!
  labelAddress(address, opts.label ?? contract.name, contract)
  return { address, contract, receipt }
}

export const encode = (c: Contract, fn: string, args: unknown[] = []): Hex => encodeFunctionData({ abi: c.abi as Abi, functionName: fn, args })

export const write = (d: { address: Hex; contract: Contract }, fn: string, args: unknown[] = [], from = get().accounts[0], opts: { value?: bigint; force?: boolean } = {}) =>
  send({ from, to: d.address, data: encode(d.contract, fn, args), value: opts.value ? toHex(opts.value) : undefined }, { contract: d.contract, force: opts.force })

export async function read<T = unknown>(d: { address: Hex; contract: Contract }, fn: string, args: unknown[] = [], from?: Hex, block = 'latest'): Promise<T> {
  try {
    const data = await rpc<Hex>('eth_call', { from, to: d.address, data: encode(d.contract, fn, args) }, block)
    return decodeFunctionResult({ abi: d.contract.abi as Abi, functionName: fn, data }) as T
  } catch (e) {
    return asRevert(e, d.contract)
  }
}

export const getBlock = (n: number | Hex | 'latest', full = true) => rpc<RpcBlock | null>('eth_getBlockByNumber', typeof n === 'number' ? toHex(n) : n, full)
export const getTx = (hash: Hex) => rpc<RpcTx | null>('eth_getTransactionByHash', hash)

/**
 * Caps on a trace's size in bytes (Anvil's `limit`, which also stops it recording). Memory is dumped
 * at every step, so a loop over 200 array items already comes to 200 MB with it and 2 MB without.
 */
const WITH_MEMORY = 24 << 20
const WITHOUT_MEMORY = 48 << 20

export interface StepTrace extends Trace {
  /** Memory contents were recorded. */
  memory: boolean
  /** Only the first steps are present; outcome and gas are still those of the whole run. */
  truncated: boolean
  /** Steps left out: before the first one, and between the calls in front of the end. */
  skipped?: number
  /** Why the end could not be shown instead of the start. */
  endError?: string
}

/** A trace that was not cut short ends by leaving the outermost frame, or with an error. */
const isWhole = ({ structLogs }: Trace) => {
  const last = structLogs[structLogs.length - 1]
  return !last || (last.depth === 1 && (!!last.error || /^(STOP|RETURN|REVERT|INVALID|SELFDESTRUCT)$/.test(last.op)))
}

const haltReason = (e: string) => e.replace(/^Some\((.*)\)$/, '$1').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()

/** A trace too long to show whole keeps its end if the run failed, or if `end` asks for it, and else its start. */
async function steps(method: string, params: unknown[], options: object, end?: boolean): Promise<StepTrace> {
  const ask = (o: object) => rpc<Trace>(method, ...params, { ...o, ...options })
  let memory = true
  let t = await ask({ enableMemory: true, limit: WITH_MEMORY }).catch((e) => {
    // A node that ignores `limit` runs into the backend's own cap.
    if (/larger than/.test(String(e?.message))) return undefined
    throw e
  })
  if (!t || !isWhole(t)) {
    memory = false
    t = await ask({ enableMemory: false, limit: WITHOUT_MEMORY })
  }
  const start: StepTrace = { ...readErrors(t), memory, truncated: !isWhole(t) }
  if (!start.truncated || !(start.failed || end)) return start
  if (WITHOUT_MEMORY * partsOf(start) > MAX_ANSWER) return { ...start, endError: 'The run is so long that the node would need gigabytes of memory to give its end.' }
  return call<StepTrace>('trace.end', { method, params, options }).then(readErrors, (e) => ({ ...start, endError: String(e?.message ?? e) }))
}

/** What the backend reads of one answer. For the end, the node has to write down the whole run first. */
const MAX_ANSWER = 256 << 20
/** About how many times as long as the recorded start the whole run is, going by gas. */
export function partsOf(trace: Trace): number {
  const used = analyzeTrace(trace, null).at(-1)?.used
  return used ? trace.gas / used : Infinity
}

/** Anvil prints errors as Rust values, Some(OutOfGas), and since 1.11 does not name an instruction that the rules do not have. */
export function readErrors<T extends Trace>(t: T): T {
  for (const l of t.structLogs) {
    if (!l.error) continue
    l.error = haltReason(l.error)
    const byte = /^opcode 0x([0-9a-f]+) not defined$/i.exec(l.op)?.[1]
    if (byte) l.op = OPCODES.get(parseInt(byte, 16))?.name ?? `UNKNOWN(0x${byte.padStart(2, '0')})`
  }
  return t
}

export const traceTx = (hash: Hex, end?: boolean) => steps('debug_traceTransaction', [hash], {}, end)
/** The place of a mined transaction: after those before it in its block, and with that block's time and fees. */
export interface Place { hash: Hex; block: Hex; index: Hex; terms: TxTerms }
export function placeOf(tx: RpcTx): Place | undefined {
  if (!tx.blockNumber || !tx.transactionIndex) return
  const { gasPrice, maxFeePerGas, maxPriorityFeePerGas, accessList, authorizationList } = tx
  // Without a fee the node also takes the base fee for zero.
  const terms: TxTerms = maxFeePerGas ? { maxFeePerGas, maxPriorityFeePerGas } : { gasPrice }
  if (accessList?.length) terms.accessList = accessList
  if (authorizationList?.length) terms.authorizationList = authorizationList
  return { hash: tx.hash, block: tx.blockNumber, index: tx.transactionIndex, terms }
}
const callAt = (tx: TxRequest, place?: Place): [unknown[], object] => [[{ ...place?.terms, ...tx }, place?.block ?? 'latest'], place ? { txIndex: place.index } : {}]
/** Runs a call without mining it, on the latest state or in the place of a transaction. `code` temporarily replaces the callee's code. */
export function traceCall(tx: TxRequest, code?: Hex, place?: Place) {
  const [params, options] = callAt(tx, place)
  return steps('debug_traceCall', params, { ...options, ...(code && tx.to ? { stateOverrides: { [tx.to]: { code } } } : {}) })
}
/** Outcome, gas and return data of a call, without its steps. */
export const simulate = (tx: TxRequest, place?: Place) => {
  const [params, options] = callAt(tx, place)
  return rpc<Trace>('debug_traceCall', ...params, { limit: 1, ...options })
}
/**
 * Whether this node can put a call in the place of a transaction: run there unchanged, the original must do
 * what it did. Nodes that do not know `txIndex` ignore it. The answer is a reason for doubt, or nothing.
 */
export async function doubtAbout(place: Place): Promise<string | undefined> {
  const [tx, receipt] = await Promise.all([getTx(place.hash), rpc<RpcReceipt | null>('eth_getTransactionReceipt', place.hash)])
  if (!tx || !receipt) return 'The original is no longer on this chain.'
  const again = await simulate({ from: tx.from, to: tx.to ?? undefined, data: tx.input, value: tx.value, gas: tx.gas }, place).catch(() => undefined)
  if (again && again.gas === Number(receipt.gasUsed) && again.failed === (receipt.status === '0x0')) return
  const was = `${receipt.status === '0x0' ? 'failed' : 'succeeded'} with ${int(receipt.gasUsed)} gas`
  return `This node cannot repeat the original exactly: it ${was}, and unchanged in the same place it ${again ? `${again.failed ? 'fails' : 'succeeds'} with ${int(again.gas)}` : 'cannot be run'}. Not every difference comes from your changes.`
}
export const callTree = (hash: Hex) => rpc<CallFrame>('debug_traceTransaction', hash, { tracer: 'callTracer', tracerConfig: { withLog: true } })
export interface StateAccount { balance?: Hex; nonce?: number; code?: Hex; storage?: Record<Hex, Hex> }
export const stateDiff = (hash: Hex) =>
  rpc<{ pre: Record<Hex, StateAccount>; post: Record<Hex, StateAccount> }>('debug_traceTransaction', hash, { tracer: 'prestateTracer', tracerConfig: { diffMode: true } })

export const snapshot = () => rpc<Hex>('evm_snapshot')
/** Reverting consumes the snapshot (and any later ones). */
export const revertTo = (id: Hex) => rpc<boolean>('evm_revert', id)
/** Runs `f`, then restores the chain to how it was. */
export async function sandbox<T>(f: () => Promise<T>): Promise<T> {
  const id = await snapshot()
  try {
    return await f()
  } finally {
    await revertTo(id)
  }
}

/** The contract an ERC-1967 proxy points to, directly or through a beacon. */
export async function behind(address: Hex, block: Hex | 'latest' = 'latest'): Promise<Hex | undefined> {
  const [direct, beacon] = await Promise.all([IMPLEMENTATION, BEACON].map(async (slot) => addressIn(await rpc<Hex>('eth_getStorageAt', address, slot, block))))
  if (direct || !beacon) return direct
  return addressIn(await rpc<Hex>('eth_call', { to: beacon, data: '0x5c60da1b' }, block).catch(() => '0x' as Hex)) // implementation()
}

/** Artifact matching each runtime code, per set of known contracts. */
const identified = new WeakMap<Contract[], Map<Hex, Contract | null>>()
/**
 * The artifact deployed at an address, by its runtime code: addresses repeat after a restart or a
 * snapshot revert, so what was there before says nothing. A label is the fallback for code that no
 * longer matches, e.g. because the project was rebuilt since. A label the user has set stays as it is,
 * whatever the code is: a proxy attached as what stands behind it keeps that name.
 */
export async function identify(address: Hex): Promise<Contract | undefined> {
  const code = await rpc<Hex>('eth_getCode', address, 'latest').catch(() => '0x' as Hex)
  const label = get().labels[address.toLowerCase()]
  if (code === '0x') return shared.of(label)
  const { contracts } = get()
  if (!identified.has(contracts)) identified.set(contracts, new Map())
  const cache = identified.get(contracts)!
  if (!cache.has(code)) cache.set(code, shared.compiled().find((c) => codeMatches(code, c)) ?? null)
  const hit = cache.get(code)
  if (!hit) return shared.of(label)
  if (!label?.kept && (label?.contract !== hit.name || !!label.lab !== !!hit.lab)) labelAddress(address, label && !label.contract ? label.name : hit.name, hit)
  return hit
}
