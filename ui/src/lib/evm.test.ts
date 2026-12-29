import { encodeAbiParameters, keccak256, parseAbi } from 'viem'
import { expect, test } from 'vitest'
import lab from '../lab/artifacts.json'
import { decodeCall, decodeRevert, parseAmount, parseArg } from './abi'
import { analyzeTrace, assemble, byteRangeToLines, codeMatches, declaration, disassemble, originalOffset, parseSourceMap, pcToRange, storageAt } from './evm'
import { arraySlot, extract, formatStored, mappingSlot } from './storage'

test('assemble and disassemble agree', () => {
  const code = assemble('PUSH1 0x02 PUSH 0 ADD ; comment\nloop: @loop JUMP\nPUSH2 1')
  expect(code).toBe('0x60025f015b61000456610001')
  expect(disassemble(code).map((i) => i.op)).toEqual(['PUSH1', 'PUSH0', 'ADD', 'JUMPDEST', 'PUSH2', 'JUMP', 'PUSH2'])
  expect(() => assemble('FOO')).toThrow('Line 1')
  expect(() => assemble('PUSH1 0x100')).toThrow('does not fit')
  expect(() => assemble('@nowhere JUMP')).toThrow('unknown label')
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

test('code matching ignores immutables only', () => {
  const c = lab.contracts.Amm as never as Parameters<typeof codeMatches>[1]
  const first = Object.values(c.immutables!)[0][0]
  const h = c.deployedBytecode.slice(2)
  const patch = (byte: number) => `0x${h.slice(0, byte * 2)}ab${h.slice(byte * 2 + 2)}`
  expect(codeMatches(patch(first.start + 5), c)).toBe(true)
  expect(codeMatches(patch(0), c)).toBe(false)
  expect(codeMatches('0x', c)).toBe(false)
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
