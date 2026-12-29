import type { Hex } from 'viem'
import type { Contract, StructLog, Trace } from '../types'
import { BY_NAME, OPCODES, type OpInfo } from './opcodes'

export interface Instruction { pc: number; op: string; info?: OpInfo; data?: Hex; index: number }

const bytesOf = (hex: string) => hex.replace(/^0x/, '')

export function disassemble(code: string): Instruction[] {
  const h = bytesOf(code)
  const out: Instruction[] = []
  for (let pc = 0; pc * 2 < h.length; ) {
    const byte = parseInt(h.substr(pc * 2, 2), 16)
    const info = OPCODES.get(byte)
    const push = info?.push ?? 0
    const data = push ? (`0x${h.substr(pc * 2 + 2, push * 2)}` as Hex) : undefined
    out.push({ pc, op: info?.name ?? `UNKNOWN(0x${h.substr(pc * 2, 2)})`, info, data, index: out.length })
    pc += 1 + push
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
  /** Gas attributable to this step, excluding what a callee spent. */
  selfGas: number
}

/** Forge's cheatcode account. A contract it deploys for `new X()` in a test runs two levels down. */
export const VM = '0x7109709ecfa91a80626ff3989d68f67f5b1dd12d'
const toAddress = (word: Hex): Hex => `0x${word.slice(2).padStart(40, '0').slice(-40)}`.toLowerCase() as Hex

/** Adds call-context and self-gas to raw structLogs. `to` is null for a creation. */
export function analyzeTrace(trace: Trace, to: Hex | null): Step[] {
  type Ctx = { code: Hex | null; storage: Hex | null }
  const root: Ctx = { code: to && (to.toLowerCase() as Hex), storage: to && (to.toLowerCase() as Hex) }
  const stack: Ctx[] = [root]
  const logs = trace.structLogs
  return logs.map((l, index) => {
    const prev = logs[index - 1]
    if (prev && l.depth > prev.depth) {
      const cur = stack[stack.length - 1]
      const target = prev.stack.length > 1 ? toAddress(prev.stack[prev.stack.length - 2]) : null
      const creates = prev.op.startsWith('CREATE') || (prev.op === 'CALL' && target === VM)
      const next: Ctx = creates ? { code: null, storage: null }
        : prev.op === 'DELEGATECALL' || prev.op === 'CALLCODE' ? { code: target, storage: cur.storage }
        : { code: target, storage: target }
      // One entry per level, so that the way back pops as many as were pushed.
      for (let d = prev.depth; d < l.depth; d++) stack.push(next)
    } else if (prev) for (let d = prev.depth; d > l.depth; d--) stack.length > 1 && stack.pop()
    const ctx = stack[stack.length - 1]
    const next = logs[index + 1]
    let selfGas = l.gasCost
    if (l.entered !== undefined) {
      // The callee's first step may be among those left out.
      selfGas = Math.max(0, l.gasCost - l.entered)
    } else if (next && next.depth > l.depth) {
      // A call's reported cost includes the gas forwarded to the callee.
      const entered = next.gas
      selfGas = Math.max(0, l.gasCost - entered)
    } else if (next && next.depth === l.depth && /CALL|^CREATE/.test(l.op) && !l.op.startsWith('CALLDATA') && l.op !== 'CALLER' && l.op !== 'CALLVALUE') {
      // No frame was entered (EOA or precompile): the forwarded gas came straight back.
      selfGas = Math.max(0, l.gas - next.gas)
    }
    return { ...l, index, codeAddress: ctx.code, storageAddress: ctx.storage, selfGas }
  })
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
