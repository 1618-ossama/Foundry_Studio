import { keccak256, type Hex } from 'viem'
import { VM, type Step } from '../lib/evm'
import { int } from '../lib/format'
import { BY_NAME } from '../lib/opcodes'
import { UPGRADES } from '../lib/upgrades'
import { asAddress, CALLS, hexNum, memSlice, moves, top, word } from './dbg-trace'

const MASK = (1n << 256n) - 1n
const clip = (h: string, n = 34) => (h.length <= n ? h : `${h.slice(0, n - 9)}…${h.slice(-6)}`)
const signed = (v: bigint) => BigInt.asIntN(256, v)

const BINARY: Record<string, string> = { ADD: '+', MUL: '×', SUB: '−', DIV: '÷', SDIV: '÷ (signed)', MOD: 'mod', SMOD: 'mod (signed)', EXP: '^', AND: '&', OR: '|', XOR: 'xor' }
const COMPARE: Record<string, string> = { LT: '<', GT: '>', SLT: '< (signed)', SGT: '> (signed)', EQ: '==' }

/** What a write did, by its price without what is for new state. */
const WRITES: Record<string, string> = Object.assign({}, ...UPGRADES.map((u) => u.writes))
/** What a step cost, and how much of that is for new state, which counts apart. */
const price = (s: Step) => `${int(s.selfGas)} gas${s.stateGas > 0 ? `, of which ${int(s.stateGas)} for new state` : ''}`
const back = (s: Step) => (s.stateGas < 0 ? `. ${int(-s.stateGas)} gas paid for new state comes back` : '')

/** One sentence about the step being looked at, using its real operands. */
export function explain(steps: Step[], i: number, name: (address: Hex) => string): string {
  const s = steps[i]
  const left = s.gap ? `${int(s.gap)} steps before this one are left out. ` : ''
  return left + sentence(steps, i, name)
}

function sentence(steps: Step[], i: number, name: (address: Hex) => string): string {
  const s = steps[i]
  // What follows missing steps says nothing about this one.
  const next = steps[i + 1]?.gap ? undefined : steps[i + 1]
  const after = next && next.depth === s.depth ? next : undefined
  // What the opcode pushed, read from the following step.
  const result = after ? top(after) : undefined
  const gas = price(s)
  const op = s.op
  const a = top(s), b = top(s, 1), c = top(s, 2)
  const gives = result === undefined ? '' : `, giving ${word(result)}`
  if (s.error === 'not activated') return `${op} fails here: the rules this runs under do not have the instruction yet. The hardfork of the node, or of the test, decides that`
  if (s.error) return `${op} fails here: ${s.error}${s.selfGas > s.gasCost ? `. That takes the ${int(s.selfGas)} gas that were left` : ''}`
  if (BINARY[op]) return `${op}: ${word(a)} ${BINARY[op]} ${word(b)}${gives} (${gas})`
  if (COMPARE[op]) return `${op}: is ${word(a)} ${COMPARE[op]} ${word(b)}?${result === undefined ? '' : result ? ' yes, pushes 1' : ' no, pushes 0'}`
  if (op === 'ISZERO') return `ISZERO: is ${word(a)} zero? ${a === 0n ? 'yes, pushes 1' : 'no, pushes 0'}`
  if (op === 'NOT') return `NOT flips every bit of ${word(a)}, giving ${word(~a & MASK)}`
  if (op === 'SHL' || op === 'SHR' || op === 'SAR') return `${op} shifts ${word(b)} ${op === 'SHL' ? 'left' : 'right'} by ${word(a)} bits${gives}`
  if (op === 'ADDMOD' || op === 'MULMOD') return `${op}: (${word(a)} ${op === 'ADDMOD' ? '+' : '×'} ${word(b)}) mod ${word(c)}${gives}`
  if (op === 'SIGNEXTEND') return `SIGNEXTEND treats ${word(b)} as a ${a + 1n}-byte signed integer${result === undefined ? '' : `, giving ${signed(result)}`}`
  if (op.startsWith('PUSH')) return `${op} puts ${result === undefined ? 'a constant' : word(result)} on the stack (${gas})`
  const { copies, swaps } = moves(s)
  if (copies !== undefined) return `${op} copies stack item ${copies + 1} (${word(top(s, copies))}) to the top`
  if (swaps) return `${op} exchanges ${word(top(s, swaps[0]))} ${swaps[0] ? `at position ${swaps[0] + 1}` : 'on top'} with ${word(top(s, swaps[1]))} at position ${swaps[1] + 1}`
  if (op === 'POP') return `POP discards ${word(a)}`
  if (op === 'MSTORE') return `MSTORE writes ${word(b)} to memory bytes ${hexNum(a)}–${hexNum(a + 31n)} (${gas}${s.selfGas > 3 ? ', including memory expansion' : ''})`
  if (op === 'MSTORE8') return `MSTORE8 writes the byte ${hexNum(b & 0xffn)} to memory offset ${hexNum(a)} (${gas})`
  if (op === 'MLOAD') return `MLOAD reads the word at memory offset ${hexNum(a)}${gives}`
  if (op === 'MCOPY') return `MCOPY copies ${c} bytes of memory from ${hexNum(b)} to ${hexNum(a)} (${gas})`
  if (op === 'MSIZE') return `MSIZE pushes the memory size${result === undefined ? '' : `, ${result} bytes`}`
  if (op === 'SLOAD') {
    const value = s.storage?.[`0x${a.toString(16).padStart(64, '0')}`]
    const v = result ?? (value ? BigInt(value) : undefined)
    return `SLOAD reads slot ${word(a)}${v === undefined ? '' : `, which holds ${word(v)}`} (${s.selfGas >= 2000 ? 'cold' : 'warm'}: ${gas})`
  }
  if (op === 'SSTORE') {
    const g = s.selfGas - s.stateGas, did = WRITES[g] ?? ''
    const what = s.stateGas > 0 ? `${did ? `${did.split(',')[0]}, ` : ''}a new slot: ${gas}` : s.stateGas < 0 ? `${int(g)} gas` : `${did || 'cost'}: ${gas}`
    return `SSTORE writes ${word(b)} to slot ${hexNum(a).length > 14 ? word(a) : hexNum(a)} (${what})${s.stateGas < 0 ? `. The slot was new in this transaction, so the ${int(-s.stateGas)} gas for new state come back` : ''}`
  }
  if (op === 'TLOAD') return `TLOAD reads transient slot ${word(a)}${gives}`
  if (op === 'TSTORE') return `TSTORE writes ${word(b)} to transient slot ${word(a)}; it is cleared when the transaction ends`
  if (op === 'KECCAK256') {
    const data = memSlice(s, a, b)
    return `KECCAK256 hashes ${b} bytes of memory at ${hexNum(a)} (${clip(data, 42)})${b <= 8192n ? `, giving ${clip(keccak256(data), 24)}` : ''} (${gas})`
  }
  if (op === 'JUMP') return `JUMP continues at pc ${a}`
  if (op === 'JUMPI') return b ? `JUMPI: the condition is ${word(b)}, so execution jumps to pc ${a}` : `JUMPI: the condition is 0, so execution falls through (no jump to pc ${a})`
  if (op === 'JUMPDEST') return 'JUMPDEST marks a place jumps may land'
  if (op === 'CALLDATALOAD') return `CALLDATALOAD reads 32 bytes of calldata from offset ${word(a)}${gives}`
  if (/^(CALLDATA|CODE|RETURNDATA)COPY$/.test(op)) return `${op} copies ${word(c)} bytes from offset ${word(b)} to memory ${hexNum(a)} (${gas})`
  if (op === 'EXTCODECOPY') return `EXTCODECOPY copies code of ${name(asAddress(a))} into memory`
  if (CALLS.test(op)) {
    if (op.startsWith('CREATE')) return `${op} deploys a contract from ${c} bytes of init code, sending ${word(a)} wei (${gas})`
    const value = op === 'CALL' || op === 'CALLCODE' ? c : 0n
    const size = op === 'CALL' || op === 'CALLCODE' ? top(s, 4) : top(s, 3)
    const who = name(asAddress(b))
    if (op === 'CALL' && asAddress(b) === VM && next && next.depth > s.depth) return `CALL asks Forge to deploy a contract (vm.deployCode), forwarding ${int(next.gas)} gas`
    const how = op === 'DELEGATECALL' || op === 'CALLCODE' ? `runs the code of ${who} against this contract's storage` : op === 'STATICCALL' ? `calls ${who} read-only` : `calls ${who}`
    return `${op} ${how} with ${size} bytes of calldata${value ? ` and ${value} wei` : ''}${s.entered !== undefined || (next && next.depth > s.depth) ? `, forwarding ${int(s.entered ?? next!.gas)} gas` : result === undefined ? '' : result ? ', which succeeds without running EVM code' : ', which fails'} (${gas}${s.asTx ? ', as Forge runs it as a transaction of its own' : ''})`
  }
  if (/^LOG\d$/.test(op)) {
    const n = Number(op.slice(3))
    return `${op} emits an event with ${n} topic${n === 1 ? '' : 's'}${n ? ` (first: ${clip(hexNum(c), 20)})` : ''} and ${word(b)} bytes of data (${gas})`
  }
  if (op === 'RETURN') return `RETURN ends this frame, returning ${word(b)} bytes: ${clip(memSlice(s, a, b), 42)}${s.stateGas >= 0 && s.selfGas > s.gasCost ? `. Storing them as the code of the new contract costs ${gas}` : back(s)}`
  if (op === 'REVERT') return `REVERT undoes this frame's state changes and returns ${word(b)} bytes: ${clip(memSlice(s, a, b), 42)}${back(s)}`
  if (op === 'STOP') return `STOP ends this frame successfully with no return data${back(s)}`
  if (op === 'INVALID') return 'INVALID aborts the frame and consumes all remaining gas'
  if (op === 'SELFDESTRUCT') return `SELFDESTRUCT sends the balance to ${name(asAddress(a))} (${gas})`
  const info = BY_NAME.get(op)
  if (!info) return `${op} (${gas})`
  const operand = info.inputs.map((n, k) => `${n} = ${word(top(s, k))}`).join(', ')
  return `${op}: ${info.doc}${operand ? ` (${operand})` : ''}${info.outputs.length && result !== undefined ? `. Pushes ${word(result)}` : ''}${info.more ? ` (${gas})` : ''}`
}
