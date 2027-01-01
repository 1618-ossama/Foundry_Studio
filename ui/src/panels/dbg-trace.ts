import type { Hex } from 'viem'
import { deepItems, BY_NAME } from '../lib/opcodes'
import { fixedSlot, together } from '../lib/proxy'
import { holds } from '../lib/upgrades'
import { analyzeTrace, gasLeft, pad32, VM, type Origin, type Step } from '../lib/evm'
import type { StorageLayout, Trace } from '../types'
import type { Creation } from './dbg-creation'

export const CALLS = /^(CALL|CALLCODE|DELEGATECALL|STATICCALL|CREATE|CREATE2)$/
export const top = (s: Step | undefined, n = 0): bigint => BigInt(s?.stack[s.stack.length - 1 - n] ?? 0)
export const asAddress = (v: bigint): Hex => `0x${(v & ((1n << 160n) - 1n)).toString(16).padStart(40, '0')}`
export const hexNum = (v: bigint) => `0x${v.toString(16)}`
/** Small numbers read better in decimal, hashes and addresses in shortened hex. */
export const word = (v: bigint) => {
  if (v < 1_000_000_000n) return v.toString()
  const h = v.toString(16)
  return h.length <= 14 ? `0x${h}` : `0x${h.slice(0, 6)}…${h.slice(-4)}`
}

export const memHex = (s: Step | undefined) => (s?.memory ?? []).map((w) => w.replace(/^0x/, '')).join('')
/** Memory beyond what has been touched reads as zero. Capped so a hostile size cannot freeze the UI. */
export function memSlice(s: Step, offset: bigint, size: bigint, cap = 8192): Hex {
  const n = Number(size > BigInt(cap) ? cap : size)
  const at = offset > 10_000_000n ? 10_000_000 : Number(offset)
  return `0x${memHex(s).slice(at * 2, (at + n) * 2).padEnd(n * 2, '0')}`
}

/** Init code has to be seen whole to be recognised; this is several times what a chain accepts. */
const INIT_CODE = 1 << 19

export interface Frame {
  id: number
  parent: number
  type: string
  /** Of its steps; not always one below the parent's. */
  depth: number
  /** Created by `vm.deployCode`, which forge puts where a test says `new X()`. */
  cheat?: boolean
  /** For a CREATE frame: which contract its init code is of. */
  creation?: Creation
  /** Step index of the opcode that entered this frame; -1 for the outermost. */
  callStep: number
  start: number
  end: number
  codeAddress: Hex | null
  storageAddress: Hex | null
  input?: Hex
  /** Of the function called, where the rest of the input is not known. */
  selector?: Hex
  value?: bigint
  output?: Hex
  /** Length of `output` in bytes, which the stack gives even without memory. */
  outputSize?: number
  /** Some of its steps are left out of a trace too long to show whole. */
  partial?: boolean
  failed: boolean
  /** Its state changes did not survive (it, or a caller, failed). */
  rolledBack: boolean
}

export interface Analysis {
  steps: Step[]
  frames: Frame[]
  frameOf: Int32Array
  /** Gas used after each step, without what was paid before the first one. */
  used: Float64Array
  /** What a transaction paid before its first step: its base cost, its calldata and, since Glamsterdam, the account of a new contract. */
  before?: number
  /** All it paid for new state, that account included. */
  forState: number
}

export interface Root { to: Hex | null; input: Hex; value: bigint; created?: Hex | null; gasLimit?: number; forge?: Origin['forge'] }

export function analyse(trace: Trace, root: Root, hasMemory: boolean): Analysis {
  const first = trace.structLogs[0]
  // In a trace too long to show whole, the first step shown is not the first of the run.
  const paid = first && root.gasLimit !== undefined ? root.gasLimit - gasLeft(first) - (first.usedBefore ?? 0) : undefined
  const before = paid !== undefined && paid >= 0 ? paid : undefined
  const steps = analyzeTrace(trace, root.to, { before, forge: root.forge })
  const frames: Frame[] = [{
    id: 0, parent: -1, type: root.to ? 'CALL' : 'CREATE', depth: steps[0]?.depth ?? 1, callStep: -1, start: 0, end: steps.length - 1,
    codeAddress: steps[0]?.codeAddress ?? null, storageAddress: steps[0]?.storageAddress ?? null,
    input: root.input, value: root.value, output: trace.returnValue, failed: trace.failed, rolledBack: false,
  }]
  const frameOf = new Int32Array(steps.length)
  const used = Float64Array.from(steps, (s) => s.used)
  const open = [0]
  const close = (s: Step, at: number) => {
    const f = frames[open.pop()!]
    const last = steps[f.end]
    f.outputSize = last && (last.op === 'RETURN' || last.op === 'REVERT') ? Number(top(last, 1)) : 0
    // Without memory, what was returned is not known, only how much.
    f.output = !f.outputSize ? '0x' : hasMemory ? memSlice(last, top(last), top(last, 1)) : undefined
    // The caller's next step holds the success flag, or the new address after CREATE.
    const result = top(s)
    f.failed = result === 0n
    if (f.type.startsWith('CREATE') && result !== 0n) {
      // A CREATE leaves the address on the stack; `vm.deployCode` returns it into memory.
      const call = steps[f.callStep]
      if (f.cheat && (!hasMemory || top(call, 6) !== 32n)) return
      const address = asAddress(f.cheat ? BigInt(memSlice(s, top(call, 5), 32n)) : result)
      f.storageAddress = address
      for (let n = f.start; n <= at; n++) if (frameOf[n] === f.id) steps[n].storageAddress = address
    }
  }
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    const prev = steps[i - 1]
    if (prev && s.depth > prev.depth) {
      const creates = prev.op.startsWith('CREATE')
      const cheat = prev.op === 'CALL' && asAddress(top(prev, 1)) === VM
      const memoryArgs = creates ? 1 : prev.op === 'CALL' || prev.op === 'CALLCODE' ? 3 : 2
      const id = frames.length
      frames.push({
        id, parent: open[open.length - 1], type: cheat ? 'CREATE' : prev.op, depth: s.depth, cheat: cheat || undefined, callStep: i - 1, start: i, end: i,
        codeAddress: s.codeAddress, storageAddress: s.storageAddress,
        input: hasMemory && !cheat ? memSlice(prev, top(prev, memoryArgs), top(prev, memoryArgs + 1), creates ? INIT_CODE : undefined) : undefined,
        value: cheat ? undefined : prev.op === 'CALL' || prev.op === 'CALLCODE' ? top(prev, 2) : creates ? top(prev) : undefined,
        failed: false, rolledBack: false,
      })
      open.push(id)
    } else while (open.length > 1 && frames[open[open.length - 1]].depth > s.depth) close(s, i - 1)
    frameOf[i] = open[open.length - 1]
    if (s.gap) frames[frameOf[i]].partial = true
    for (const id of open) frames[id].end = i
  }
  if (!root.to && root.created) {
    const address = root.created.toLowerCase() as Hex
    frames[0].storageAddress = address
    for (let n = 0; n < steps.length; n++) if (frameOf[n] === 0) steps[n].storageAddress = address
  }
  for (const f of frames) f.rolledBack = f.failed || (f.parent >= 0 && frames[f.parent].rolledBack)
  if (!hasMemory) readInputs(steps, frames, frameOf)
  const { account } = holds('state')!
  // Before Glamsterdam, a creation pays 53,000 and its calldata, and up to 3,072 for the size of the init code.
  const made = !root.to && before !== undefined && before - calldataGas(root.input) > account
  return { steps, frames, frameOf, used, before, forState: steps.reduce((n, s) => n + s.stateGas, made ? account : 0) }
}

const calldataGas = (data: Hex) => (data.slice(2).match(/../g) ?? []).reduce((n, b) => n + (b === '00' ? 4 : 16), 0)

/** Which items of the stack, counted from the top, a step copies or swaps. */
export function moves(s: Step): { copies?: number; swaps?: [number, number] } {
  const k = Number(/^(?:DUP|SWAP)(\d+)$/.exec(s.op)?.[1] ?? s.items?.[0])
  if (!k) return {}
  return s.op.startsWith('DUP') ? { copies: k - 1 } : { swaps: s.op === 'EXCHANGE' ? [k, s.items![1]] : [0, k] }
}

/** DUPN, SWAPN and EXCHANGE name their items in the code, which a trace does not repeat. `codeOf` gives that of a frame. */
export async function readItems({ steps, frames, frameOf }: Analysis, codeOf: (f: Frame) => Promise<string | undefined> | string | undefined) {
  const codes = new Map<number, string | undefined>()
  for (const s of steps) {
    const deep = BY_NAME.get(s.op)?.deep, f = frameOf[s.index]
    if (!deep) continue
    if (!codes.has(f)) codes.set(f, await codeOf(frames[f]))
    const code = codes.get(f)
    if (code) s.items = deepItems(parseInt(code.slice(4 + s.pc * 2, 6 + s.pc * 2) || '00', 16), deep)
  }
}

/**
 * Without memory, what a call was given is known as far as its code has read it word by word, which it does
 * with arguments of fixed size. The size is on the caller's stack.
 */
function readInputs(steps: Step[], frames: Frame[], frameOf: Int32Array) {
  const LIMIT = 4096
  const seen = new Map<number, string[]>()
  for (const f of frames) {
    if (f.callStep < 0 || f.input !== undefined || f.type.startsWith('CREATE')) continue
    const size = top(steps[f.callStep], f.type === 'CALL' || f.type === 'CALLCODE' ? 4 : 3)
    if (size === 0n) f.input = '0x'
    else if (size <= LIMIT) seen.set(f.id, Array<string>(Number(size)).fill(''))
  }
  if (!seen.size) return
  for (let i = 0; i < steps.length - 1; i++) {
    if (steps[i].op !== 'CALLDATALOAD' || frameOf[i + 1] !== frameOf[i] || steps[i + 1].gap) continue
    const bytes = seen.get(frameOf[i]), at = top(steps[i])
    if (!bytes || at >= bytes.length) continue
    pad32(steps[i + 1].stack.at(-1)!).slice(2).match(/../g)!.forEach((b, k) => { if (Number(at) + k < bytes.length) bytes[Number(at) + k] = b })
  }
  for (const [id, bytes] of seen) {
    if (bytes.every(Boolean)) frames[id].input = `0x${bytes.join('')}`
    else if (bytes.length > 3 && bytes.slice(0, 4).every(Boolean)) frames[id].selector = `0x${bytes.slice(0, 4).join('')}`
  }
}

export interface Preimage { hash: Hex; data: string }
/** Every KECCAK256 input short enough to be a storage-slot derivation. */
export const preimages = (steps: Step[]): Preimage[] =>
  steps.flatMap((s, i) => {
    if (s.op !== 'KECCAK256' || !s.memory) return []
    const size = top(s, 1)
    if (size !== 32n && size !== 64n) return []
    const data = memSlice(s, top(s), size)
    return steps[i + 1] ? [{ hash: pad32(steps[i + 1].stack.at(-1)!), data: data.slice(2) }] : []
  })

/** Names slots that are declared variables, mapping entries or array items. */
/** Names slots by all of `layouts`, and those that mean the same everywhere. */
export function slotNamer(layouts: StorageLayout[], seen: Preimage[]) {
  const namers = layouts.map((l) => namer(l, seen))
  return (slot: Hex): string | undefined => together(namers.map((f) => f(slot))) ?? fixedSlot(slot)
}

function namer(layout: StorageLayout, seen: Preimage[]) {
  const names = new Map<bigint, string>()
  for (const v of layout.storage) {
    const n = BigInt(v.slot)
    names.set(n, names.has(n) ? `${names.get(n)}, ${v.label}` : v.label)
  }
  const arrays: [bigint, string][] = []
  for (const p of seen) {
    const base = names.get(BigInt(`0x${p.data.slice(-64)}`))
    if (!base) continue
    if (p.data.length === 128) names.set(BigInt(p.hash), `${base}[${word(BigInt(`0x${p.data.slice(0, 64)}`))}]`)
    else arrays.push([BigInt(p.hash), base])
  }
  return (slot: Hex): string | undefined => {
    const n = BigInt(slot)
    const direct = names.get(n)
    if (direct) return direct
    for (const [start, name] of arrays) if (n >= start && n - start < 10_000n) return `${name}[${n - start}]`
  }
}

/** Few enough points to draw. The total can fall, where gas for new state comes back, so each stretch keeps its lowest and its highest. */
export function sample(used: Float64Array, max = 1500): [number, number][] {
  const n = used.length, parts = max / 2
  if (n <= max) return Array.from(used, (v, i) => [i, v])
  const at = new Set([0, n - 1])
  for (let k = 0; k < parts; k++) {
    let low = Math.floor((k * n) / parts), high = low
    for (let i = low; i < Math.floor(((k + 1) * n) / parts); i++) {
      if (used[i] < used[low]) low = i
      if (used[i] > used[high]) high = i
    }
    at.add(low).add(high)
  }
  return [...at].sort((a, b) => a - b).map((i) => [i, used[i]])
}

const REVERT_END = /^JUMPDEST,(PUSH\d+,)MLOAD,DUP1,SWAP2,SUB,SWAP1,REVERT$/
/** Does a revert's end that several statements may share begin at step `i`? */
export const sharedRevert = (steps: Step[], i: number): boolean =>
  steps[i].op === 'JUMPDEST' && steps[i - 1]?.op === 'JUMP' && steps[i + 7]?.op === 'REVERT' && REVERT_END.test(steps.slice(i, i + 8).map((s) => s.op).join())
/**
 * Which step's source to show at step `i`. With the optimizer, solc lets alike `require`s share the last
 * instructions of their revert and maps those to only one of them; the statement that jumped there is
 * the last one of the user's own code before them.
 */
export function sourceStep({ steps, frameOf }: Analysis, i: number, own: (step: Step) => boolean): number {
  let start = i
  while (start > 0 && i - start < 8 && steps[start].op !== 'JUMPDEST') start--
  if (!sharedRevert(steps, start)) return i
  for (let k = start - 1; k >= 0 && frameOf[k] === frameOf[i]; k--) if (own(steps[k])) return k
  return i
}

/** More steps than a caller needs to pass on a callee's revert. */
const BUBBLE = 60
/**
 * Where a failed run went wrong: the frame that first reverted, and in it the last step for which
 * `own` holds. Without the second part a failed assertion would point into the assertion library.
 */
export function failureStep({ steps, frames, frameOf }: Analysis, own: (step: Step) => boolean): number {
  const size = (f: Frame) => (f.output === undefined ? f.outputSize : (f.output.length - 2) / 2)
  // Passed on unchanged, as far as can be told.
  const same = (a: Frame, b: Frame) => (a.output !== undefined && b.output !== undefined ? a.output === b.output : size(a) === size(b))
  let frame = frames[0]
  for (;;) {
    const child = frames.findLast((c) => c.parent === frame.id)
    if (!child?.failed || !same(child, frame) || frame.end - child.end > BUBBLE) break
    frame = child
  }
  for (let i = frame.end; i >= frame.start; i--) if (frameOf[i] === frame.id && own(steps[i])) return i
  return frame.end
}
