import { toHex, type Hex } from 'viem'
import { decodeRevert } from '../lib/abi'
import { call } from '../backend'
import { doubtAbout, getTx, placeOf, readErrors, receiptOf, rpc, traceCall, traceTx, type Place, type StepTrace } from '../lib/chain'
import { assemble } from '../lib/evm'
import { completed, have, type Build, type Sent } from '../lib/built'
import { upgrade } from '../lib/upgrades'
import { get, isEarly, LAB, loadContracts, shared, type DebugTarget, type Label } from '../store'
import type { Contract, TxRequest } from '../types'
import { findCreations, versionThatRan } from './dbg-creation'
import { analyse, readItems, type Analysis } from './dbg-trace'
import type { Compiled } from './dbg-vars-model'
import { cancelJob } from './tests-state'

export const SCRATCH: Hex = '0x00000000000000000000000000000000c0dec0de'
/** Enough for any example, and little enough that a runaway loop still traces quickly. */
export const PLAYGROUND_GAS = 1_000_000

/** Settings of a re-run that `DebugTarget` cannot express, keyed by the target object. */
export const extras = new WeakMap<DebugTarget, { from?: Hex; gas?: Hex; place?: Place }>()

export type TestTarget = Extract<DebugTarget, { kind: 'test' }>
/** What a test run knows about its own addresses, none of which exist on the node. */
export interface TestRun {
  name: string
  labels: Record<string, Label>
  /** By address, as compiled for this run. */
  contracts: Record<string, Contract>
  builds: Record<string, Build>
  /** The outermost calls: setUp, the calls of an invariant sequence, and the test. */
  phases: { to: Hex; input: Hex; failed: boolean }[]
  phase: number
  /** How many steps of the whole run come before this phase. */
  first: number
  /** With it, random inputs come again. Absent if the project sets one. */
  fuzzSeed?: string
  compiled: Compiled
}

export interface Run extends Analysis {
  test?: TestRun
  id: number
  target: DebugTarget
  from: Hex
  to: Hex | null
  input: Hex
  value: bigint
  gasLimit?: Hex
  /** Of the transaction, or of the one a simulated call ran in the place of. Without it, the latest state. */
  place?: Place
  /** Of a simulated call: the block at whose end it ran, or that its place is in. */
  block?: Hex
  /** Why a run in that place may differ from the original for another reason than its changes. */
  doubt?: string
  trace: StepTrace
  /** For a plain empty trace: does the callee have code at all? */
  calleeHasCode: boolean
  reason?: string
}

let ids = 0

/** The failed test that the core records before anybody has asked for it. */
let early: { of: string; drop: () => void } | undefined
const keyOf = (t: TestTarget) => JSON.stringify([t.opts, t.phase])

/** Has the run of a test recorded, so that it is there when the debugger asks. What is returned stops that. */
export function prepare(target: TestTarget): () => void {
  let running = true
  const drop = () => {
    clearTimeout(patience)
    if (early === mine) early = undefined
    if (running) void cancelJob(isEarly, () => running)
  }
  const mine = { of: keyOf(target), drop }, patience = setTimeout(drop, 10_000)
  early?.drop()
  early = mine
  call('forge.debug', { ...target.opts, phase: target.phase, early: true }).catch(() => {}).finally(() => {
    running = false
    clearTimeout(patience)
  })
  return drop
}

interface TestTrace extends Pick<TestRun, 'first' | 'fuzzSeed' | 'compiled'> { artifacts: Sent; phases: TestRun['phases']; phase: number; contracts: Record<string, string>; from: Hex; to: Hex; input: Hex; value: Hex; gasLimit: number; /** What Forge calls them. */ rules?: string | null; trace: StepTrace }

async function loadTest(target: TestTarget): Promise<Run> {
  // Another one would only be waited for. This one is waited for in the core.
  if (early?.of !== keyOf(target)) early?.drop()
  const root = get().project?.root
  const had = get(), r = await call<TestTrace>('forge.debug', { ...target.opts, phase: target.phase, have: have(had) })
  // Forge has just written these, so they match the code that ran even under other compiler settings.
  const artifacts = completed(r.artifacts, had)
  if (get().project?.root !== root) throw new Error('The project was closed while its test was running.')
  // If the project's own build was not up to date, it is now.
  void loadContracts().catch(() => {})
  const contracts = Object.fromEntries(Object.entries(r.contracts).flatMap(([address, id]) => {
    const c = artifacts.contracts.find((x) => `${x.source}:${x.name}` === id)
    return c ? [[address, c]] : []
  }))
  const { from, to, input } = r, trace = readErrors(r.trace)
  const value = BigInt(r.value)
  const analysis = analyse(trace, { to, input, value, gasLimit: r.gasLimit, forge: { rules: upgrade(r.rules) } }, trace.memory)
  // Forge says which contract is where, but not which of several things that it was compiled to.
  for (const [address, c] of artifacts.others.length ? Object.entries(contracts) : []) {
    const others = artifacts.others.filter((x) => x.name === c.name && x.source === c.source)
    const ran = analysis.steps.filter((s, k) => s.codeAddress?.toLowerCase() === address && !analysis.frames[analysis.frameOf[k]].type.startsWith('CREATE'))
    if (others.length) contracts[address] = versionThatRan([c, ...others], ran) ?? c
  }
  await readItems(analysis, (f) => (f.type.startsWith('CREATE') ? f.input : contracts[f.codeAddress ?? '']?.deployedBytecode))
  findCreations(analysis, { memory: trace.memory, contracts: [...artifacts.contracts, ...artifacts.others, ...LAB] })
  // Forge names an account by its runtime code, and a constructor that failed leaves none to go by.
  for (const f of analysis.frames) {
    const c = f.creation && f.storageAddress ? artifacts.contracts.find((x) => x.source === f.creation!.code?.source && x.name === f.creation!.name) : undefined
    if (c) contracts[f.storageAddress!.toLowerCase()] ??= c
  }
  const reason = trace.failed ? decodeRevert(trace.returnValue, [...Object.values(contracts), ...shared.known()]) ?? analysis.steps.at(-1)?.error : undefined
  return {
    ...analysis, id: ++ids, target, from, to, input, value, gasLimit: toHex(r.gasLimit), trace, calleeHasCode: false, reason,
    test: { name: target.name, labels: target.labels, contracts, builds: artifacts.builds, phases: r.phases, phase: r.phase, first: r.first, fuzzSeed: r.fuzzSeed ?? undefined, compiled: r.compiled },
  }
}

export async function load(target: DebugTarget): Promise<Run> {
  if (target.kind === 'test') return loadTest(target)
  const extra = extras.get(target) ?? {}
  let from: Hex, to: Hex | null, input: Hex, value: bigint, gasLimit: Hex | undefined
  let trace: StepTrace, created: Hex | null = null, place = extra.place, code: Hex | undefined, block: Hex | undefined
  // Asked at the same time, so that nobody waits longer.
  const doubt = place && doubtAbout(place)
  if (target.kind === 'tx') {
    const tx = await getTx(target.hash)
    if (!tx) throw new Error(`Transaction ${target.hash} is not on this chain. It may belong to an earlier node session; pick a newer one.`)
    const receipt = await receiptOf(target.hash)
    ;({ from, to, input, value: value } = { ...tx, value: BigInt(tx.value) })
    gasLimit = tx.gas
    created = receipt.contractAddress
    place = placeOf(tx)
    trace = await traceTx(target.hash, target.end)
  } else {
    const request: TxRequest = target.kind === 'call'
      ? target.request
      : { from: extra.from ?? get().accounts[0], to: SCRATCH, data: target.calldata ?? '0x', value: target.value, gas: extra.gas ?? toHex(PLAYGROUND_GAS) }
    code = target.kind === 'call' ? target.code : assemble(target.asm)
    from = request.from
    to = request.to ?? null
    input = request.data ?? '0x'
    value = BigInt(request.value ?? 0)
    gasLimit = request.gas
    ;[trace, block] = await Promise.all([traceCall(request, code, place), place?.block ?? rpc<Hex>('eth_blockNumber')])
  }
  const analysis = analyse(trace, { to, input, value, created, gasLimit: gasLimit && Number(gasLimit) }, trace.memory)
  await readItems(analysis, (f) => (f.type.startsWith('CREATE') ? f.input : f.id === 0 && code ? code : rpc<Hex>('eth_getCode', f.codeAddress, 'latest').catch(() => undefined)))
  findCreations(analysis, { memory: trace.memory, contracts: shared.compiled(), imported: !!get().imported.length })
  const calleeHasCode = !trace.structLogs.length && !!to && (await rpc<Hex>('eth_getCode', to, 'latest')) !== '0x'
  const reason = trace.failed ? decodeRevert(trace.returnValue, shared.known()) ?? analysis.steps.at(-1)?.error : undefined
  return { ...analysis, id: ++ids, target, from, to, input, value, gasLimit, place, block, doubt: await doubt, trace, calleeHasCode, reason }
}

export async function latestTransaction(): Promise<Hex | undefined> {
  const head = Number(await rpc<Hex>('eth_blockNumber'))
  for (let n = head; n >= 0 && n > head - 200; n--) {
    const b = await rpc<{ transactions: Hex[] } | null>('eth_getBlockByNumber', toHex(n), false)
    if (b?.transactions.length) return b.transactions.at(-1)
  }
}
