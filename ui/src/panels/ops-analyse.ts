import { toEventSelector, toFunctionSelector, type AbiFunction, type Hex } from 'viem'
import { disassemble, type Instruction } from '../lib/evm'
import type { Contract } from '../types'

export interface Metadata { start: number; bytes: number; solc?: string }

/** solc appends CBOR metadata followed by its two-byte length; it is data, not code. */
export function metadataOf(hex: string): Metadata | undefined {
  const n = hex.length / 2
  if (n < 4) return
  const length = parseInt(hex.slice(-4), 16)
  const start = n - 2 - length
  if (start < 0 || length < 4 || !/^a[1-4]/i.test(hex.slice(start * 2))) return
  const body = hex.slice(start * 2, -4)
  const v = /64736f6c6343([0-9a-f]{6})/i.exec(body)?.[1]
  // Require a key solc actually writes, so code ending in a plausible length is not swallowed.
  if (!v && !/6469706673|65627a7a72/i.test(body)) return
  return { start, bytes: length + 2, solc: v?.match(/../g)!.map((b) => parseInt(b, 16)).join('.') }
}

export interface Program {
  code: string
  bytes: number
  instructions: Instruction[]
  metadata?: Metadata
  /** pc -> instruction index of every JUMPDEST. */
  dests: Map<number, number>
  /** 4-byte selector -> signature, from the contract's ABI. */
  selectors: Map<string, { signature: string; kind: 'function' | 'error' }>
}

export function parseHex(text: string): string {
  const h = text.replace(/\s+/g, '').replace(/^0x/i, '')
  if (!/^[0-9a-f]*$/i.test(h)) throw new Error('Bytecode may only contain hex digits. Unlinked library placeholders cannot be disassembled.')
  if (h.length % 2) throw new Error('Bytecode has an odd number of hex digits; a byte is two.')
  return h.toLowerCase()
}

export function program(code: string, abi?: Contract['abi']): Program {
  const metadata = metadataOf(code)
  const instructions = disassemble(metadata ? code.slice(0, metadata.start * 2) : code)
  const selectors: Program['selectors'] = new Map()
  for (const item of abi ?? []) {
    if (item.type !== 'function' && item.type !== 'error') continue
    const signature = `${item.name}(${item.inputs.map((p) => p.type).join(',')})`
    const selector = item.type === 'function' ? toFunctionSelector(item as AbiFunction) : toEventSelector(signature).slice(0, 10)
    selectors.set(selector as Hex, { signature, kind: item.type })
  }
  return {
    code,
    bytes: code.length / 2,
    instructions,
    metadata,
    dests: new Map(instructions.filter((i) => i.op === 'JUMPDEST').map((i) => [i.pc, i.index])),
    selectors,
  }
}

/** A pushed value that lands on a JUMPDEST: a jump when the next opcode jumps, otherwise likely a return label. */
export function target(p: Program, i: Instruction): { index: number; pc: number; jumps: boolean } | undefined {
  if (i.op !== 'PUSH1' && i.op !== 'PUSH2' && i.op !== 'PUSH3') return
  const pc = Number(i.data)
  const index = p.dests.get(pc)
  if (index === undefined) return
  const jumps = /^JUMPI?$/.test(p.instructions[i.index + 1]?.op ?? '')
  return jumps || i.op === 'PUSH2' ? { index, pc, jumps } : undefined
}
