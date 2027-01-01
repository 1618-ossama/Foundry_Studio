import type { Hex } from 'viem'
import type { Contract, StructLog, Trace } from '../types'
import { BY_NAME, deepByte, deepItems, OPCODES, type OpInfo } from './opcodes'
import { holds, storing, UPGRADES, type Upgrade } from './upgrades'

export interface Instruction { pc: number; op: string; info?: OpInfo; data?: Hex; index: number; /** Which items of the stack DUPN, SWAPN or EXCHANGE means. */ items?: number[] }

const bytesOf = (hex: string) => hex.replace(/^0x/, '')

export function disassemble(code: string): Instruction[] {
  const h = bytesOf(code)
  const out: Instruction[] = []
  for (let pc = 0; pc * 2 < h.length; ) {
    const byte = parseInt(h.substr(pc * 2, 2), 16)
    const info = OPCODES.get(byte)
    // Past the end of the code are zeros.
    const items = info?.deep && deepItems(parseInt(h.substr(pc * 2 + 2, 2) || '00', 16), info.deep)
    const operand = info?.push || (items ? 1 : 0)
    const data = operand ? (`0x${h.substr(pc * 2 + 2, operand * 2)}` as Hex) : undefined
    out.push(info?.deep && !items ? { pc, op: `INVALID_${info.name}`, index: out.length } : { pc, op: info?.name ?? `UNKNOWN(0x${h.substr(pc * 2, 2)})`, info, data, index: out.length, items })
    pc += 1 + operand
  }
  return out
}

/** Assembles mnemonics. `;` and `//` start comments, `name:` defines a JUMPDEST label, `@name` pushes it. */
export function assemble(src: string): Hex {
  const tokens = src
    .split('\n')
    .flatMap((l, line) => l.replace(/(;|\/\/).*$/, '').trim().split(/\s+/).filter(Boolean).map((t) => ({ t, line: line + 1 })))
  const bytes: string[] = []
  const labels = new Map<string, number>()
  const fixups: { at: number; name: string; line: number }[] = []
  const fail = (line: number, m: string): never => {
    throw new Error(`Line ${line}: ${m}`)
  }
  const literal = (t: string, line: number): string => {
    if (!/^(0x[0-9a-f]+|\d+)$/i.test(t)) fail(line, `expected a number, got "${t}"`)
    const h = BigInt(t).toString(16)
    return h.length % 2 ? `0${h}` : h
  }
  for (let i = 0; i < tokens.length; i++) {
    const { t, line } = tokens[i]
    if (t.endsWith(':')) {
      labels.set(t.slice(0, -1), bytes.length)
      bytes.push('5b')
      continue
    }
    if (t.startsWith('@')) {
      bytes.push('61')
      fixups.push({ at: bytes.length, name: t.slice(1), line })
      bytes.push('00', '00')
      continue
    }
    const name = t.toUpperCase()
    if (name === 'PUSH') {
      const v = literal(tokens[++i]?.t ?? '', line)
      if (v === '00') bytes.push('5f')
      else bytes.push((0x5f + v.length / 2).toString(16), ...v.match(/../g)!)
      continue
    }
    const info = BY_NAME.get(name) ?? fail(line, `unknown opcode "${t}"`)
    bytes.push(info.code.toString(16).padStart(2, '0'))
    if (info.deep) {
      const items = Array.from({ length: info.deep }, () => Number(BigInt(`0x${literal(tokens[++i]?.t ?? '', line)}`)))
      const byte = deepByte(items) ?? fail(line, info.deep === 1 ? `${name} takes a number from 17 to 235` : 'EXCHANGE takes two numbers, the smaller one first, that add up to 30 at most')
      bytes.push(byte.toString(16).padStart(2, '0'))
    }
    if (info.push) {
      const v = literal(tokens[++i]?.t ?? '', line)
      if (v.length > info.push * 2) fail(line, `value does not fit in ${name}`)
      bytes.push(...v.padStart(info.push * 2, '0').match(/../g)!)
    }
  }
  for (const f of fixups) {
    const pc = labels.get(f.name) ?? fail(f.line, `unknown label "@${f.name}"`)
    const h = pc.toString(16).padStart(4, '0')
    bytes[f.at] = h.slice(0, 2)
    bytes[f.at + 1] = h.slice(2)
  }
  return `0x${bytes.join('')}`
}

export interface SourceRange { start: number; length: number; file: number; /** `i`: a JUMP into a function, `o`: out of one. */ jump: string }

/** Decodes solc's compressed source map into one entry per instruction. */
export function parseSourceMap(map: string): SourceRange[] {
  let s = 0, l = 0, f = -1, j = '-'
  return map.split(';').map((e) => {
    const [a, b, c, d] = e.split(':')
    if (a) s = Number(a)
    if (b) l = Number(b)
    if (c) f = Number(c)
    if (d) j = d
    return { start: s, length: l, file: f, jump: j }
  })
}

export const pcToRange = (code: string, map: string): Map<number, SourceRange> => {
  const ranges = parseSourceMap(map)
  return new Map(disassemble(code).flatMap((i) => (ranges[i.index] ? [[i.pc, ranges[i.index]] as const] : [])))
}

/** solc offsets are UTF-8 bytes. Returns 1-based line/column positions for a byte range. */
export function byteRangeToLines(source: string, start: number, length: number) {
  const bytes = new TextEncoder().encode(source)
  const dec = new TextDecoder()
  const at = (n: number) => {
    const before = dec.decode(bytes.subarray(0, Math.min(n, bytes.length))).split('\n')
    return { line: before.length, column: before[before.length - 1].length + 1 }
  }
  return { start: at(start), end: at(start + length) }
}

/** `len` bytes were compiled in place of bytes start..end of the file. */
export interface Edit { start: number; end: number; len: number }
/** Maps an offset in the source as compiled back to the file on disk. `edits` are in file order. */
export function originalOffset(offset: number, edits: Edit[] = []): number {
  let shift = 0
  for (const e of edits) {
    const from = e.start + shift
    if (offset < from) break
    if (offset < from + e.len) return e.start
    shift += e.len - (e.end - e.start)
  }
  return offset - shift
}

export interface Step extends StructLog {
  index: number
  /** Account whose code runs, and whose storage is used (they differ under DELEGATECALL). */
  codeAddress: Hex | null
  storageAddress: Hex | null
  /** Gas this step cost, without what a callee spent. Below zero where gas for new state comes back. */
  selfGas: number
  /** The part of it that is for new state: storage slots, accounts, and the code of contracts. */
  stateGas: number
  /** Gas used up to here, this step included, without what a transaction pays before its first step. */
  used: number
  /** Forge runs a call that a test makes as a transaction of its own, whose base cost is then in `selfGas`. */
  asTx?: boolean
  /** Which items of the stack DUPN, SWAPN or EXCHANGE means. */
  items?: number[]
}

/** Forge's cheatcode account. A contract it deploys for `new X()` in a test runs two levels down. */
export const VM = '0x7109709ecfa91a80626ff3989d68f67f5b1dd12d'
const toAddress = (word: Hex): Hex => `0x${word.slice(2).padStart(40, '0').slice(-40)}`.toLowerCase() as Hex

/** What is left before a step: the gas of its frame, and what the transaction has apart for new state. */
export const gasLeft = (l: StructLog) => l.gas + (l.stateGasReservoir ?? 0)
const ENDS = /^(STOP|RETURN|REVERT|INVALID|SELFDESTRUCT)$/
const MAKES = /^(CALL|CREATE2?)$/
/** A failure that takes the rest of the gas, as all but a REVERT do. */
const burns = (l: StructLog) => !!l.error && !/^revert$/i.test(l.error)
/** The size a RETURN gives, which for a creation is that of the code. */
const returned = (l: StructLog) => (l.op === 'RETURN' ? Number(BigInt(l.stack[l.stack.length - 2] ?? 0)) : 0)

interface Open {
  code: Hex | null
  storage: Hex | null
  /** It is a constructor. */
  creates: boolean
  /** The step that entered it; what the caller has left meanwhile. */
  call: number
  kept: number
  /** What it and its callees paid for new state. That comes back if it fails. */
  state: number
}
export interface Origin {
  /** What was paid before the first step, if known. */
  before?: number
  /** Forge recorded the steps of a test, under these rules. */
  forge?: { rules?: Upgrade }
}

/**
 * Adds to raw structLogs whose code runs and what each step cost. `to` is null for a creation.
 *
 * The costs come from the gas that is left, as the recorded ones leave out what the end of a call costs: storing the
 * code of a new contract, the gas that a failure burns and, since Glamsterdam, the return of what was paid for state
 * that is undone. Forge also loses count in a frame that has paid for new state: it then records 0, or too little.
 */
export function analyzeTrace(trace: Trace, to: Hex | null, { before, forge }: Origin = {}): Step[] {
  const price = holds('state')!
  const logs = trace.structLogs, steps: Step[] = []
  const self = to && (to.toLowerCase() as Hex)
  const open: Open[] = [{ code: self, storage: self, creates: !to, call: -1, kept: 0, state: 0 }]
  const deposit = (size: number, now: boolean) => storing(size, now ? UPGRADES.at(-1)! : UPGRADES[0])
  const apartNow = !!forge?.rules && !!holds('state', forge.rules)

  const enter = (s: Step, next: StructLog) => {
    const cur = open[open.length - 1]
    const target = s.stack.length > 1 ? toAddress(s.stack[s.stack.length - 2]) : null
    const creates = s.op.startsWith('CREATE') || (s.op === 'CALL' && target === VM)
    // The callee's first step may be among those left out.
    const entered = s.entered ?? next.gas, apart = (s.entered === undefined ? next.stateGasReservoir : s.apart) ?? 0
    const rest = s.gas - s.gasCost
    // What a call hands on is in its recorded cost. For a creation only Forge adds it.
    if (!s.op.startsWith('CREATE') || rest < entered) {
      s.selfGas = Math.max(0, s.gasCost - entered)
      s.stateGas = creates && (!forge || apartNow) && s.selfGas > price.account / 2 ? price.account : 0
    } else {
      // All but a 64th of what was left after paying for the account was handed on.
      const paid = rest - entered - Math.floor(entered / 63) + (s.stateGasReservoir ?? 0) - apart
      s.stateGas = paid > price.account / 2 ? price.account : 0
      s.selfGas = s.gasCost + s.stateGas
    }
    const frame = { creates, call: s.index, state: 0, ...(creates ? { code: null, storage: null } : { code: target, storage: s.op === 'DELEGATECALL' || s.op === 'CALLCODE' ? cur.storage : target }) }
    // One entry per level, so that the way back pops as many as were pushed.
    for (let d = s.depth; d < next.depth; d++) open.push({ ...frame, kept: d === s.depth ? s.kept ?? gasLeft(s) - s.selfGas - entered - apart : 0 })
  }

  const leave = (s: Step, next: StructLog) => {
    let kept = 0, state = 0, frame: Open | undefined
    for (let d = s.depth; d > next.depth && open.length > 1; d--) {
      frame = open.pop()!
      kept += frame.kept
      state += frame.state
    }
    if (!frame) return
    const caller = open[open.length - 1], call = steps[frame.call]
    // The caller's next step has the outcome on top of its stack.
    const failed = BigInt(next.stack[next.stack.length - 1] ?? 1) === 0n
    const size = frame.creates && !failed ? returned(s) : 0
    const total = gasLeft(s) + kept - gasLeft(next)
    const [code, forCode] = deposit(size, forge ? apartNow : total - s.gasCost >= size * price.byte)
    const back = failed ? state + call.stateGas : 0
    if (forge) {
      // What the end costs is known by its price. The rest is the call's, whose recorded cost may be wrong, and which pays for a transaction of its own.
      s.selfGas = failed && burns(s) ? s.gas - call.stateGas : s.gasCost + code - back
      const more = total - s.selfGas
      if (more > 0) call.selfGas += more
      if (apartNow && size && call.selfGas >= price.account + 12_000) call.stateGas = price.account
      call.asTx = call.depth === steps[0].depth && call.selfGas - call.stateGas >= 12_000
    }
    // What came back to a caller that had paid for the state is seen only here in a test.
    const late = forge ? Math.min(0, total - s.selfGas) : 0
    if (!forge || late) s.selfGas = total
    if (failed) s.stateGas = -back
    else if (size || late) s.stateGas = forCode + late
    else if (s.stateGasCost === undefined && s.op === 'SELFDESTRUCT' && s.selfGas >= price.account) s.stateGas = price.account
    caller.state += state + call.stateGas + s.stateGas
  }

  const go = (s: Step, next: StructLog) => {
    const frame = open[open.length - 1]
    // Also right for a call that enters no frame: the gas it hands on comes straight back.
    s.selfGas = gasLeft(s) - gasLeft(next)
    const makes = MAKES.test(s.op)
    if (s.stateGasCost === undefined) {
      // Where the trace does not say, the price does: it is far above all others.
      if (s.op === 'SSTORE') s.stateGas = s.selfGas >= price.slot ? price.slot : s.selfGas < 0 ? -price.slot : 0
      else if (makes && s.selfGas >= price.account && BigInt(next.stack[next.stack.length - 1] ?? 0) && (s.op !== 'CALL' || BigInt(s.stack[s.stack.length - 3] ?? 0))) s.stateGas = price.account
    }
    frame.state += s.stateGas
  }

  const end = (s: Step, used: number) => {
    const { state } = open[0], partial = steps.some((x) => x.usedBefore !== undefined)
    if (trace.failed) {
      // Another failure than REVERT takes the rest of the gas, but not what was apart for new state.
      s.selfGas = partial && before !== undefined ? trace.gas - before - used : burns(s) ? gasLeft(s) - (logs[0].stateGasReservoir ?? 0) : s.gasCost - state
      s.stateGas = burns(s) || !partial ? -state : Math.min(0, s.selfGas - s.gasCost)
    } else if (!to && returned(s)) {
      const size = returned(s), [now] = deposit(size, true), [then] = deposit(size, false)
      // Which price it was is told by what the trace says of new state, or by what is missing in the total.
      const rest = before === undefined ? then : trace.gas - before - used - s.gasCost
      const [code, forCode] = deposit(size, logs.some((l) => l.stateGasCost !== undefined || l.stateGasReservoir !== undefined) || Math.abs(rest - now) < Math.abs(rest - then))
      s.selfGas = s.gasCost + code
      s.stateGas = forCode
    }
  }

  for (let index = 0; index < logs.length; index++) {
    const l = logs[index], next = logs[index + 1], { code, storage } = open[open.length - 1]
    const s: Step = { ...l, index, codeAddress: code, storageAddress: storage, selfGas: l.gasCost + (l.stateGasCost ?? 0), stateGas: l.stateGasCost ?? 0, used: 0 }
    steps.push(s)
    if (next && next.depth > l.depth) enter(s, next)
    else if (next && next.depth < l.depth) leave(s, next)
    else if (next && !next.gap) go(s, next)
  }
  let used = 0
  const last = steps[steps.length - 1]
  for (const s of steps) {
    used = s.usedBefore ?? used
    if (s === last && s.depth === steps[0].depth && (s.error || ENDS.test(s.op))) end(s, used)
    used += s.selfGas
    s.used = used
  }
  return steps
}

/** Storage as known at step `i`, per account, from the SLOAD/SSTOREs executed so far. */
export function storageAt(steps: Step[], i: number): Map<string, Map<Hex, { value: Hex; written: boolean; step: number }>> {
  const out = new Map<string, Map<Hex, { value: Hex; written: boolean; step: number }>>()
  for (let n = 0; n <= i && n < steps.length; n++) {
    const s = steps[n]
    if ((s.op !== 'SLOAD' && s.op !== 'SSTORE') || !s.stack.length) continue
    const slot = pad32(s.stack[s.stack.length - 1])
    const write = s.op === 'SSTORE'
    const value = write ? s.stack[s.stack.length - 2] : s.storage?.[slot] ?? steps[n + 1]?.stack.at(-1)
    if (value === undefined) continue
    const who = s.storageAddress ?? 'new contract'
    if (!out.has(who)) out.set(who, new Map())
    const had = out.get(who)!.get(slot)
    out.get(who)!.set(slot, { value: pad32(value), written: write || (had?.written ?? false), step: n })
  }
  return out
}

export const pad32 = (h: string): Hex => `0x${bytesOf(h).padStart(64, '0')}`

/** True when `code` was produced by this artifact, ignoring immutables and the metadata trailer. */
export function codeMatches(code: string, c: Pick<Contract, 'deployedBytecode' | 'immutables'>): boolean {
  const a = bytesOf(code).toLowerCase()
  const b = bytesOf(c.deployedBytecode).toLowerCase()
  if (!a || a.length !== b.length) return false
  const mask = new Uint8Array(a.length / 2)
  for (const refs of Object.values(c.immutables ?? {})) for (const r of refs) mask.fill(1, r.start, r.start + r.length)
  for (let i = 0; i < mask.length; i++) if (!mask[i] && a.substr(i * 2, 2) !== b.substr(i * 2, 2)) return false
  return true
}

type Creating = Pick<Contract, 'bytecode' | 'linkReferences'>
/** Where the metadata hash sits: it differs between builds of the same code, also for contracts created inside. */
const METADATA = /(?<=a264697066735822)[0-9a-f]{68}/g

/** The stretches of `hex` outside `holes`, with their places. */
function between(hex: string, holes: [number, number][]): [number, string][] {
  const out: [number, string][] = []
  let at = 0
  for (const [start, end] of [...holes, [hex.length, hex.length]].sort((a, b) => a[0] - b[0])) {
    if (start > at) out.push([at, hex.slice(at, start)])
    at = Math.max(at, end)
  }
  return out
}

const parts = new WeakMap<Creating, { length: number; exact: [number, string][]; loose: [number, string][] }>()
/**
 * Does `init` begin with the creation code of `c`? 2: yes, 1: but for metadata hashes, 0: no. What follows
 * the code is the constructor's arguments. Library addresses, filled in when linking, are not compared.
 */
export function creationFit(init: string, c: Creating): 0 | 1 | 2 {
  if (!parts.has(c)) {
    const code = bytesOf(c.bytecode ?? '').toLowerCase()
    const links = Object.values(c.linkReferences ?? {}).flatMap((l) => Object.values(l).flat())
      .map((r): [number, number] => [r.start * 2, (r.start + r.length) * 2])
    const hashes = [...code.matchAll(METADATA)].map((m): [number, number] => [m.index, m.index + m[0].length])
    parts.set(c, { length: code.length, exact: between(code, links), loose: between(code, [...links, ...hashes]) })
  }
  const { length, exact, loose } = parts.get(c)!
  const has = ([at, text]: [number, string]) => init.startsWith(text, at)
  if (!length || init.length < length || !loose.every(has)) return 0
  return exact.every(has) ? 2 : 1
}

/**
 * The contracts that `init` code (hex, any case) creates, best first by length of the code and then by
 * exactness. More than one only when they cannot be told apart; the project's own go before built-in ones.
 */
export function matchCreation(init: string, contracts: Contract[]): Contract[] {
  const hex = bytesOf(init).toLowerCase()
  let best: Contract[] = [], score = 0
  for (const c of contracts) {
    const fit = creationFit(hex, c)
    if (!fit) continue
    const s = c.bytecode.length * 4 + fit * 2 + (c.lab ? 0 : 1)
    if (s > score) [best, score] = [[c], s]
    else if (s === score && !best.some((b) => b.source === c.source && b.name === c.name)) best.push(c)
  }
  return best
}

/** The declaration of contract `name` in `source`, with the comment above it. */
export function declaration(source: string, name: string): string {
  const lines = source.split('\n')
  let start = lines.findIndex((l) => new RegExp(`^(abstract )?(contract|library) ${name}\\b`).test(l))
  if (start < 0) return source
  // Formatted source closes a contract in the first column, unless it is empty and on one line.
  const end = /\{\s*\}$/.test(lines[start]) ? start : lines.findIndex((l, i) => i > start && l.startsWith('}'))
  while (start > 0 && lines[start - 1].startsWith('//')) start--
  return lines.slice(start, end + 1).join('\n')
}
