import { encodeAbiParameters, encodeFunctionData, parseAbi, type Hex } from 'viem'
import { expect, test } from 'vitest'
import lab from '../lab/artifacts.json'
import { byteRangeToLines, creationFit, matchCreation, pcToRange, VM } from '../lib/evm'
import type { Contract, StructLog } from '../types'
import { codeAt, creationCode, creationName, findCreations, versionThatRan } from './dbg-creation'
import { analyse, sourceStep } from './dbg-trace'

const of = (name: keyof typeof lab.contracts) => ({ name, ...lab.contracts[name], lab: true }) as unknown as Contract
const Amm = of('Amm'), Token = of('Token')
const args = encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], [`0x${'11'.repeat(20)}`, `0x${'22'.repeat(20)}`, 30n])
const init = `${Amm.bytecode}${args.slice(2)}` as Hex
const names = (hits: Contract[]) => hits.map((c) => c.name)

test('init code is recognised with arguments appended, also for a contract with immutables', () => {
  expect(Object.keys(Amm.immutables!).length).toBeGreaterThan(0)
  expect(creationFit(init.slice(2), Amm)).toBe(2)
  expect(names(matchCreation(init, [Token, Amm]))).toEqual(['Amm'])
  expect(matchCreation(Amm.bytecode.slice(0, -2) as Hex, [Amm])).toEqual([])
  expect(matchCreation(init, [Token, of('Lending')])).toEqual([])
  expect(matchCreation('0x', [Amm, { ...Amm, bytecode: '0x' }])).toEqual([])
})

const fake = (name: string, bytecode: string, more: Partial<Contract> = {}) =>
  ({ name, source: `src/${name}.sol`, abi: [], bytecode: `0x${bytecode}`, deployedBytecode: '0x', sourceMap: '', creationSourceMap: '0:1:0', immutables: null, ...more }) as Contract

test('of two versions of a contract, the one that ran is told by its instructions', () => {
  const [paris, later] = [fake('A', '', { deployedBytecode: '0x60005b00' }), fake('A', '', { deployedBytecode: '0x5f5b00' })]
  const ran = (...steps: [number, string][]) => versionThatRan([paris, later], steps.map(([pc, op]) => ({ pc, op })))
  expect(ran([0, 'PUSH1'], [2, 'JUMPDEST'], [3, 'STOP'])).toBe(paris)
  expect(ran([0, 'PUSH0'], [1, 'JUMPDEST'])).toBe(later)
  // Nothing ran there, or neither of them did.
  expect(ran()).toBe(paris)
  expect(ran([0, 'ADD'])).toBeUndefined()
})

test('library places and metadata hashes are not compared', () => {
  const linked = fake('L', `6001__$${'a'.repeat(34)}$__6002`, { linkReferences: { 'src/M.sol': { M: [{ start: 2, length: 20 }] } } })
  expect(creationFit(`6001${'cd'.repeat(20)}6002ff`, linked)).toBe(2)
  expect(creationFit(`6001${'cd'.repeat(20)}6003`, linked)).toBe(0)
  // A child's metadata sits in the middle of its factory's code.
  const meta = (hash: string) => `6001a264697066735822${hash.repeat(34)}64736f6c634300081e00336002`
  const built = fake('F', meta('11'))
  expect(creationFit(meta('22'), built)).toBe(1)
  // The one built exactly so goes first.
  expect(names(matchCreation(`0x${meta('22')}`, [built, fake('G', meta('22'))]))).toEqual(['G'])
})

test('the longest match wins, and equal code is a tie unless the project has one of them', () => {
  const short = fake('Short', '6001'), long = fake('Long', '60016002')
  expect(names(matchCreation('0x60016002ff', [short, long]))).toEqual(['Long'])
  expect(names(matchCreation('0x6001', [short, fake('Other', '6001')]))).toEqual(['Short', 'Other'])
  expect(names(matchCreation('0x6001', [fake('Built', '6001', { lab: true }), short]))).toEqual(['Short'])
  expect(names(matchCreation('0x6001', [short, { ...short }]))).toEqual(['Short'])
})

const log = (op: string, depth: number, stack: (number | bigint | string)[] = [], memory?: string): StructLog =>
  ({ pc: 0, op, gas: 100000, gasCost: 3, depth, stack: stack.map((v) => `0x${BigInt(v).toString(16)}` as Hex), memory: memory === undefined ? undefined : [`0x${memory}`] })
const trace = (structLogs: StructLog[]) => ({ gas: 0, failed: false, returnValue: '0x' as Hex, structLogs })
const root = { to: `0x${'aa'.repeat(20)}` as Hex, input: '0x' as Hex, value: 0n }
const created = `0x${'bb'.repeat(20)}`

test('a CREATE frame takes its init code from memory, whole, and says which contract it is', () => {
  const code = init.slice(2)
  expect(code.length / 2).toBeGreaterThan(1000)
  const steps = () => [log('CREATE', 1, [code.length / 2, 0, 0], code), log('JUMPDEST', 2), log('STOP', 2), log('STOP', 1, [created])]
  const run = analyse(trace(steps()), root, true)
  findCreations(run, { memory: true, contracts: [Token, Amm] })
  const frame = run.frames[1]
  expect(frame.creation).toMatchObject({ name: 'Amm', args: [`0x${'11'.repeat(20)}`, `0x${'22'.repeat(20)}`, '30'] })
  expect(creationName(frame, {}, 'contract', (a) => a.slice(0, 4))).toBe('new Amm(0x11, 0x22, 30)')
  // The address has a name already: that one is shown.
  expect(creationName(frame, { [created]: { name: 'Pool' } }, 'contract')).toMatch(/^new Pool\(/)
  expect(codeAt(run, run.steps[1], () => Token)).toBe(creationCode(Amm))
  expect(codeAt(run, run.steps[0], () => Token)).toBe(Token)
  // Its map leads into the constructor.
  const text = lab.sources[Amm.source as keyof typeof lab.sources]
  const lines = [...pcToRange(Amm.bytecode, Amm.creationSourceMap!).values()].filter((r) => r.file >= 0).map((r) => text.split('\n')[byteRangeToLines(text, r.start, r.length).start.line - 1])
  expect(lines.some((l) => l.includes('require(feeBps_ < 10_000'))).toBe(true)

  const unknown = analyse(trace(steps()), root, true)
  findCreations(unknown, { memory: true, contracts: [Token], imported: true })
  expect(unknown.frames[1].creation!.why).toMatch(/does not match any contract.*imported experiment/)
  expect(codeAt(unknown, unknown.steps[1], () => Token)).toBeUndefined()

  const blind = analyse(trace(steps().map((s) => ({ ...s, memory: undefined }))), root, false)
  findCreations(blind, { memory: false, contracts: [Amm] })
  expect(blind.frames[1].creation!.why).toMatch(/^Memory was not recorded/)
})

test('a deployment transaction takes its init code from the input', () => {
  const run = analyse(trace([log('STOP', 1)]), { to: null, input: init, value: 0n }, false)
  findCreations(run, { memory: false, contracts: [Amm] })
  expect(run.frames[0].creation).toMatchObject({ name: 'Amm' })
})

test('vm.deployCode, which forge makes of `new X()`, is a creation two levels down', () => {
  const abi = parseAbi(['function deployCode(string,bytes,bytes32)'])
  const data = encodeFunctionData({ abi, args: [`${Amm.source}:Amm`, args, `0x${'00'.repeat(32)}`] }).slice(2)
  // Inside a call, which must still be open when the creation has returned.
  const run = analyse(trace([
    log('CALL', 1, [0, 0, 0, 0, 0, root.to, 1]),
    log('CALL', 2, [32, 0, data.length / 2, 0, 0, VM, 1], data),
    log('SSTORE', 4, [1, 0]), log('STOP', 4),
    log('ISZERO', 2, [1], created.slice(2).padStart(64, '0')),
    log('STOP', 2), log('STOP', 1, [1]),
  ]), root, true)
  findCreations(run, { memory: true, contracts: [Amm] })
  expect(run.frames.map((f) => [f.type, f.parent, f.start, f.end])).toEqual([['CALL', -1, 0, 6], ['CALL', 0, 1, 5], ['CREATE2', 1, 2, 3]])
  expect(run.frames[2]).toMatchObject({ failed: false, storageAddress: created, input: init, creation: { name: 'Amm' } })
  expect(run.steps[2]).toMatchObject({ codeAddress: null, storageAddress: created })
  expect([run.steps[4].codeAddress, run.steps[6].codeAddress]).toEqual([root.to, root.to])
})

test('a revert that two requires share shows the one that jumped there', () => {
  const tail = ['JUMPDEST', 'PUSH1', 'MLOAD', 'DUP1', 'SWAP2', 'SUB', 'SWAP1', 'REVERT']
  const run = analyse(trace(['JUMPI', 'PUSH1', 'JUMP', ...tail].map((op) => log(op, 1))), root, false)
  for (const i of [3, 7, 10]) expect(sourceStep(run, i, (s) => s.op === 'JUMPI')).toBe(0)
  expect(sourceStep(run, 2, () => true)).toBe(2)
  // Reached by falling through, the block is the first one's own.
  const fallen = analyse(trace(['PUSH1', ...tail].map((op) => log(op, 1))), root, false)
  expect(sourceStep(fallen, 8, () => true)).toBe(8)
})
