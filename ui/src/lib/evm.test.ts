import { encodeAbiParameters, keccak256, parseAbi } from 'viem'
import { describe, expect, it, test } from 'vitest'
import lab from '../lab/artifacts.json'
import { decodeCall, decodeLog, decodeRevert, parseAmount, parseArg } from './abi'
import { nameOf } from './names'
import { analyzeTrace, assemble, byteRangeToLines, codeMatches, declaration, disassemble, originalOffset, parseSourceMap, pcToRange, storageAt } from './evm'
import { arraySlot, extract, formatStored, mappingSlot } from './storage'
import { upgrade } from './upgrades'
import type { StructLog } from '../types'

test('assemble and disassemble agree', () => {
  const code = assemble('PUSH1 0x02 PUSH 0 ADD ; comment\nloop: @loop JUMP\nPUSH2 1')
  expect(code).toBe('0x60025f015b61000456610001')
  expect(disassemble(code).map((i) => i.op)).toEqual(['PUSH1', 'PUSH0', 'ADD', 'JUMPDEST', 'PUSH2', 'JUMP', 'PUSH2'])
  expect(() => assemble('FOO')).toThrow('Line 1')
  expect(() => assemble('PUSH1 0x100')).toThrow('does not fit')
  expect(() => assemble('@nowhere JUMP')).toThrow('unknown label')
})

test('deep stack instructions are read as EIP-8024 says', () => {
  const read = (code: string) => disassemble(code).map((i) => [i.op, ...(i.items ?? []), ...(i.info?.push ? [i.data] : [])].join(' '))
  const cases: [string, string[]][] = [
    ['e680', ['DUPN 17']], ['e7db', ['SWAPN 108']], ['e89d', ['EXCHANGE 2 3']], ['e82f', ['EXCHANGE 1 19']],
    ['e850', ['EXCHANGE 14 16']], ['e851', ['EXCHANGE 14 15']], ['e6805b', ['DUPN 17', 'JUMPDEST']],
    // A byte that older tools take for an instruction stays one.
    ['e75b', ['INVALID_SWAPN', 'JUMPDEST']], ['e6605b', ['INVALID_DUPN', 'PUSH1 0x5b']], ['e7610000', ['INVALID_SWAPN', 'PUSH2 0x0000']],
    ['e65f', ['INVALID_DUPN', 'PUSH0']], ['e852', ['INVALID_EXCHANGE', 'MSTORE']],
    // Past the end of the code are zeros.
    ['e6', ['DUPN 145']],
  ]
  for (const [code, is] of cases) expect(read(code), code).toEqual(is)
  // Every byte that means something is what its items are assembled to, and nothing else can be written.
  for (const op of ['DUPN', 'SWAPN', 'EXCHANGE']) {
    const code = { DUPN: 'e6', SWAPN: 'e7', EXCHANGE: 'e8' }[op]!
    const bytes = Array.from({ length: 256 }, (_, b) => `${code}${b.toString(16).padStart(2, '0')}`).filter((c) => disassemble(c)[0].items)
    expect(bytes.length).toBe(op === 'EXCHANGE' ? 210 : 219)
    for (const c of bytes) expect(assemble(read(c)[0])).toBe(`0x${c}`)
  }
  for (const wrong of ['DUPN 16', 'SWAPN 236', 'EXCHANGE 3 2', 'EXCHANGE 2 2', 'EXCHANGE 0 1', 'EXCHANGE 14 17', 'DUPN', 'EXCHANGE 1']) expect(() => assemble(wrong), wrong).toThrow('Line 1')
  expect(disassemble('4b')[0].op).toBe('SLOTNUM')
})

test('source maps cover real bytecode', () => {
  expect(parseSourceMap('1:2:0:i;;:9::o')).toEqual([{ start: 1, length: 2, file: 0, jump: 'i' }, { start: 1, length: 2, file: 0, jump: 'i' }, { start: 1, length: 9, file: 0, jump: 'o' }])
  const c = lab.contracts.Amm
  const src = lab.sources[c.source as keyof typeof lab.sources]
  const swap = [...pcToRange(c.deployedBytecode, c.sourceMap).values()].filter((r) => String(r.file) === c.sourceId)
  const lines = new Set(swap.map((r) => byteRangeToLines(src, r.start, r.length).start.line))
  expect(lines.has(src.split('\n').findIndex((l) => l.includes('emit Swap(')) + 1)).toBe(true)
})

test('offsets survive forge rewriting the source', () => {
  // "ab[new X]cd[;]ef" compiled as "ab<10 bytes>cd<3 bytes>ef"
  const edits = [{ start: 2, end: 7, len: 10 }, { start: 9, end: 9, len: 3 }]
  expect([0, 1, 2, 11, 12, 13, 14, 16, 17, 18].map((o) => originalOffset(o, edits))).toEqual([0, 1, 2, 2, 7, 8, 9, 9, 9, 10])
  expect(originalOffset(5)).toBe(5)
})

test('byte ranges handle multi-byte text', () => {
  expect(byteRangeToLines('é\nab', 3, 1)).toEqual({ start: { line: 2, column: 1 }, end: { line: 2, column: 2 } })
})

test('delegatecall runs foreign code on own storage', () => {
  const A = `0x${'a'.repeat(40)}` as const
  const b = `0x${'b'.repeat(40)}` as const
  const log = (op: string, depth: number, stack: `0x${string}`[] = [], gas = 1000, gasCost = 3) => ({ pc: 0, op, gas, gasCost, depth, stack })
  const steps = analyzeTrace(
    { gas: 0, failed: false, returnValue: '0x', structLogs: [log('DELEGATECALL', 1, ['0x0', b, '0x1'], 1000, 800), log('SSTORE', 2, ['0x7', '0x0'], 700), log('STOP', 1)] },
    A,
  )
  expect(steps[1]).toMatchObject({ codeAddress: b, storageAddress: A })
  expect(steps[2].codeAddress).toBe(A)
  expect(steps[0].selfGas).toBe(100)
  expect(BigInt(storageAt(steps, 1).get(A)!.values().next().value!.value)).toBe(7n)
  expect(storageAt(steps, 0).size).toBe(0)
})

test('calls that enter no frame are not charged the gas they forward', () => {
  const log = (op: string, gas: number, gasCost: number) => ({ pc: 0, op, gas, gasCost, depth: 1, stack: [] })
  const steps = analyzeTrace({ gas: 0, failed: false, returnValue: '0x', structLogs: [log('CALL', 10_000, 9_800), log('POP', 7_400, 2)] }, null)
  expect(steps[0].selfGas).toBe(2_600)
})

describe('what a step cost', () => {
  type Row = [op: string, depth: number, gas: number, cost: number, more?: Partial<StructLog> & { top?: (number | bigint)[] }]
  const B = 0xbbn
  const run = (rows: Row[], { to = '0xaa', gas = 0, failed = false, ...of }: { to?: `0x${string}` | null; gas?: number; failed?: boolean } & Parameters<typeof analyzeTrace>[2] = {}) =>
    analyzeTrace({ gas, failed, returnValue: '0x', structLogs: rows.map(([op, depth, left, gasCost, { top = [], ...more } = {}], pc) => ({ pc, op, depth, gas: left, gasCost, stack: top.map((v) => `0x${v.toString(16)}` as const), ...more })) }, to, of)
  const costs = (rows: Row[], of?: Parameters<typeof run>[1]) => run(rows, of).map((s) => [s.op, s.selfGas, ...(s.stateGas ? [s.stateGas] : [])])
  const call = [0, 0, 0, 0, 0, B, 0]

  // All of them as Anvil 1.11 recorded them, without the steps between.
  it('shows the price of a creation and of its code, before Glamsterdam and after', () => {
    const before = run([['CREATE', 1, 2_978_602, 32_014], ['SSTORE', 2, 2_900_548, 22_100], ['RETURN', 2, 2_878_448, 0, { top: [121, 0] }], ['DUP1', 1, 2_900_288, 3, { top: [B] }], ['STOP', 1, 2_900_285, 0]])
    expect(before.map((s) => s.selfGas)).toEqual([32_014, 22_100, 24_200, 3, 0])
    expect(before.every((s) => !s.stateGas)).toBe(true)
    const rows: Row[] = [
      ['CREATE', 1, 2_984_602, 12_014, { stateGasCost: 183_600 }], ['SSTORE', 2, 2_745_411, 12_100, { stateGasCost: 97_920 }],
      ['RETURN', 2, 2_635_391, 0, { top: [121, 0] }], ['DUP1', 1, 2_493_814, 3, { top: [B] }], ['STOP', 1, 2_493_811, 0],
    ]
    const now = [['CREATE', 195_614, 183_600], ['SSTORE', 110_020, 97_920], ['RETURN', 185_154, 185_130], ['DUP1', 3], ['STOP', 0]]
    expect(costs(rows)).toEqual(now)
    // Anvil 1.10 adds to a call what its callee paid.
    rows[0][4]!.stateGasCost = 466_650
    expect(costs(rows)).toEqual(now)
    expect(run(rows).at(-1)!.used).toBe(195_614 + 110_020 + 185_154 + 3)
  })

  it('gives back what a failed call paid for new state, and counts the gas a failure burns', () => {
    const rows = (end: Row, next: number): Row[] => [['CALL', 1, 984_462, 969_082, { top: call }], ['SSTORE', 2, 968_982, 12_100, { stateGasCost: 97_920 }], end, ['SWAP3', 1, next, 3, { top: [0] }], ['STOP', 1, next - 3, 0]]
    expect(costs(rows(['REVERT', 2, 858_962, 0], 972_262))).toEqual([['CALL', 100], ['SSTORE', 110_020, 97_920], ['REVERT', -97_920, -97_920], ['SWAP3', 3], ['STOP', 0]])
    // What was paid for state out of the frame's gas is lost with it.
    expect(costs(rows(['INVALID', 2, 858_962, 0, { error: 'invalid opcode' }], 15_380))[2]).toEqual(['INVALID', 858_962, -97_920])
  })

  it('counts what comes from the gas that a transaction has apart', () => {
    const rows = (end: Row, next: Partial<StructLog>): Row[] => [
      ['CALL', 1, 16_761_678, 16_499_779, { top: call, stateGasReservoir: 3_222_784 }], ['SSTORE', 2, 16_499_679, 12_100, { stateGasCost: 97_920, stateGasReservoir: 3_222_784 }], end,
      ['POP', 1, 16_749_478, 2, { top: [end[0] === 'REVERT' ? 0 : 1], ...next }],
    ]
    expect(costs(rows(['REVERT', 2, 16_487_579, 0, { stateGasReservoir: 3_124_864 }], { stateGasReservoir: 3_222_784 })).slice(0, 3)).toEqual([['CALL', 100], ['SSTORE', 110_020, 97_920], ['REVERT', -97_920, -97_920]])
    expect(costs(rows(['STOP', 2, 16_487_579, 0, { stateGasReservoir: 3_124_864 }], { stateGasReservoir: 3_124_864 })).slice(0, 3)).toEqual([['CALL', 100], ['SSTORE', 110_020, 97_920], ['STOP', 0]])
    // The account of a new contract comes from there as well, and all but a 64th of the other gas is handed on.
    const left = 16_761_678 - 12_014, entered = left - Math.floor(left / 64), code = { top: [121, 0], stateGasReservoir: 3_039_184 }
    expect(costs([['CREATE', 1, 16_761_678, 12_014, { stateGasReservoir: 3_222_784 }], ['RETURN', 2, entered, 0, code], ['STOP', 1, left - 24, 0, { top: [B], stateGasReservoir: 3_039_184 - 185_130 }]]).slice(0, 2))
      .toEqual([['CREATE', 195_614, 183_600], ['RETURN', 185_154, 185_130]])
  })

  it('tells the end of a transaction from its receipt', () => {
    // 1,435 bytes of code, at 200 gas each and at 1,530.
    const end = (gas: number, before: number) => costs([['SSTORE', 1, 4_923_665, 22_100], ['RETURN', 1, 4_901_565, 0, { top: [1435, 0] }]], { to: null, gas, before })[1]
    expect(end(76_288 + 22_100 + 287_000, 76_288)).toEqual(['RETURN', 287_000])
    expect(end(230_888 + 22_100 + 2_195_820, 230_888)).toEqual(['RETURN', 2_195_820, 2_195_550])
    const write: Row = ['SSTORE', 1, 984_728, 12_100, { stateGasCost: 97_920 }]
    expect(costs([write, ['REVERT', 1, 874_708, 0]], { failed: true })[1]).toEqual(['REVERT', -97_920, -97_920])
    expect(costs([write, ['POP', 1, 874_708, 2, { error: 'stack underflow' }]], { failed: true })[1]).toEqual(['POP', 874_708, -97_920])
  })

  it('does not rely on the costs that Forge records', () => {
    // In a frame that has paid for new state they are 0, and too little for calls.
    const rows: Row[] = [
      ['SSTORE', 1, 1_071_114_091, 12_100], ['POP', 1, 1_071_004_071, 0],
      ['CALL', 1, 1_071_004_069, 1_054_171_786, { top: call }], ['SSTORE', 2, 1_054_269_606, 12_100], ['SSTORE', 2, 1_054_159_586, 0], ['REVERT', 2, 1_054_049_566, 0],
      ['POP', 1, 1_070_964_705, 0, { top: [0] }], ['STOP', 1, 1_070_964_703, 0],
    ]
    const steps = run(rows, { forge: { rules: upgrade('amsterdam') } })
    expect(steps.map((s) => [s.op, s.selfGas, s.stateGas])).toEqual([
      ['SSTORE', 110_020, 97_920], ['POP', 2, 0], ['CALL', 15_164, 0], ['SSTORE', 110_020, 97_920], ['SSTORE', 110_020, 97_920], ['REVERT', -195_840, -195_840], ['POP', 2, 0], ['STOP', 0, 0],
    ])
    // Each call of a test is a transaction of its own, and pays for that.
    expect(steps.filter((s) => s.asTx).map((s) => s.op)).toEqual(['CALL'])
    expect(steps.at(-1)!.used).toBe(rows[0][2] - rows.at(-1)![2])

    // The same for a creation, which Forge records with what it hands on: 195,614 and 63/64 of the rest, less the 97,920 it lost.
    const rest = 1_056_381_035 - 195_614, entered = rest - Math.floor(rest / 64)
    const made = (forge: { rules?: ReturnType<typeof upgrade> }) => run([
      ['SSTORE', 1, 1_056_491_058, 12_100], ['POP', 1, 1_056_381_038, 0], ['CREATE', 1, 1_056_381_035, 195_614 + entered - 97_920], ['RETURN', 2, entered, 0, { top: [121, 0] }],
      ['STOP', 1, rest - 185_154, 0, { top: [B] }],
    ], { forge }).slice(2, 4).map((s) => [s.op, s.selfGas, s.stateGas])
    expect(made({ rules: upgrade('amsterdam') })).toEqual([['CREATE', 195_614, 183_600], ['RETURN', 185_154, 185_130]])
    // Under rules without a name here, nothing is said of state, and the total is right all the same.
    expect(made({}).map((s) => s[2])).toEqual([0, 0])
    expect(made({}).reduce((n, s) => n + Number(s[1]), 0)).toBe(195_614 + 185_154)
  })
})

test('code matching ignores immutables only', () => {
  const c = lab.contracts.Amm as never as Parameters<typeof codeMatches>[1]
  const first = Object.values(c.immutables!)[0][0]
  const h = c.deployedBytecode.slice(2)
  const patch = (byte: number) => `0x${h.slice(0, byte * 2)}ab${h.slice(byte * 2 + 2)}`
  expect(codeMatches(patch(first.start + 5), c)).toBe(true)
  expect(codeMatches(patch(0), c)).toBe(false)
  expect(codeMatches('0x', c)).toBe(false)
})

test('a transfer of ETH is an event with an amount', () => {
  const address = '0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE', word = (n: string) => `0x${n.padStart(64, '0')}` as const
  const topics = ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef' as const, word('aa'), word('bb')]
  const e = decodeLog({ address, topics, data: word('de0b6b3a7640000') }, [])
  expect([e?.contract, e?.name, e?.args.map((a) => [a.name, a.type, a.value]).at(-1)]).toEqual(['ETH', 'Transfer', ['amount', 'wei', '1000000000000000000 (1 ETH)']])
  // From any other address it is a token's, as far as an ABI is known.
  expect(decodeLog({ address: '0xaa', topics, data: word('1') }, [])).toBeUndefined()
  expect([nameOf({}, address), nameOf({ [address.toLowerCase()]: { name: 'mine' } }, address), nameOf({}, '0xaa')]).toEqual(['ETH', 'mine', undefined])
})

test('argument parsing', () => {
  expect(parseAmount('1.5 ether')).toBe(1500000000000000000n)
  expect(parseAmount('1e18')).toBe(10n ** 18n)
  expect(parseAmount('-3')).toBe(-3n)
  expect(() => parseAmount('1.5')).toThrow()
  expect(parseArg({ type: 'uint256[]', name: 'v' }, '[1, 115792089237316195423570985008687907853269984665640564039457584007913129639935]')).toEqual([1n, 2n ** 256n - 1n])
  expect(parseArg({ type: 'tuple', name: 't', components: [{ type: 'bool', name: 'x' }, { type: 'uint8', name: 'y' }] } as never, '[true, 2]')).toEqual({ x: true, y: 2n })
  expect(() => parseArg({ type: 'address', name: 'to' }, '0x12')).toThrow('not an address')
})

test('decoding', () => {
  const abi = parseAbi(['function f(uint256 a, bool b)', 'error Nope(uint256 have)'])
  const c = [{ name: 'C', abi }]
  const data = (keccak256('0x66') && '0x') as `0x${string}`
  expect(decodeCall(data, c)).toBeUndefined()
  expect(decodeRevert(`0x08c379a0${encodeAbiParameters([{ type: 'string' }], ['bad']).slice(2)}`, c)).toBe('bad')
  expect(decodeRevert(`0xeeaa9e6f${encodeAbiParameters([{ type: 'string' }], ['1 != 2']).slice(2)}`, c)).toBe('1 != 2')
  expect(decodeRevert(`0x4e487b71${'11'.padStart(64, '0')}`, c)).toBe('Panic(arithmetic overflow)')
})

test('storage decoding', () => {
  const word = `0x${'00'.repeat(7)}01${'0000000000000002'}${'1'.padStart(32, '0')}` as const
  expect(BigInt(extract(word, 0, 16))).toBe(1n)
  expect(BigInt(extract(word, 16, 8))).toBe(2n)
  expect(extract(word, 24, 1)).toBe('0x01')
  expect(formatStored('0xff', { encoding: 'inplace', label: 'int8', numberOfBytes: '1' })).toBe('-1')
  expect(formatStored(`0x${'73686f7274'.padEnd(62, '0')}0a`, { encoding: 'bytes', label: 'string', numberOfBytes: '32' })).toBe('"short"')
  expect(mappingSlot(`0x${'11'.repeat(20)}`, 'address', 3n)).toBe(keccak256(`0x${'11'.repeat(20).padStart(64, '0')}${'3'.padStart(64, '0')}`))
  expect(arraySlot(4n, 5n, 16).offset).toBe(16)
})

test('a declaration is shown whole', () => {
  for (const [name, c] of Object.entries(lab.contracts)) {
    const text = declaration((lab.sources as Record<string, string>)[c.source], name)
    const count = (x: string) => text.split(x).length - 1
    expect(count('{'), name).toBe(count('}'))
    expect(text.match(/^(abstract )?(contract|library) \w+/gm), name).toEqual([expect.stringMatching(` ${name}$`)])
    expect(text.endsWith('}'), name).toBe(true)
  }
  // An empty function body is not the end of the contract.
  expect(declaration(lab.sources['security-lab/src/TxOrigin.sol'], 'OriginWallet')).toContain('tx.origin == owner')
  expect(declaration('// a\ncontract A {}\ncontract B {\n}', 'A')).toBe('// a\ncontract A {}')
})
