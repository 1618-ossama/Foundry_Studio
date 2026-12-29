import { decodeFunctionData, parseAbi, toFunctionSignature, type Abi, type AbiFunction } from 'viem'
import { describe, expect, it } from 'vitest'
import type { Contract } from '../types'
import type { FuzzStep, FuzzTest } from './fuzz-types'
import { calldata, finding, fuzzReport, passed, proofOf, properties, relative, replayOf, sequenceTest, targets, valueText, verdict } from './tests-fuzzers-model'

const abi = parseAbi([
  'struct Pair { uint128 a; string note; }',
  'function add(uint256 a)',
  'function signed(int8 a, bool b, address who)',
  'function raw(bytes4 tag, bytes data, string text)',
  'function lists(uint256[] xs, uint8[2][] grid, string[] names)',
  'function pairs(Pair p, Pair[] more)',
  'function property_small() view returns (bool)',
  'function echidna_fine() view returns (bool)',
  'function property_args(uint256 x) view returns (bool)',
  'function property_number() view returns (uint256)',
])
const contract = (name: string, patch: Partial<Contract> = {}): Contract => ({ name, source: `src/${name}.sol`, kind: 'contract', abi, bytecode: '0x60', deployedBytecode: '0x60', sourceMap: '', immutables: null, ...patch })
const fn = (s: string) => ({ type: 'function' as const, name: s, inputs: [], outputs: [], stateMutability: 'nonpayable' as const })
const step = (f: string, args: string[], patch: Partial<FuzzStep> = {}): FuzzStep => ({ function: f, args, sender: '0x0000000000000000000000000000000000010000', value: '0', blocks: 0, time: 0, ...patch })
const signature = (name: string) => toFunctionSignature((abi as Abi).find((x): x is AbiFunction => x.type === 'function' && x.name === name)!)
const sent = (name: string, args: string[]) => decodeFunctionData({ abi, data: calldata(contract('Prop'), step(signature(name), args)) }).args

describe('choosing contracts', () => {
  it('takes as properties only functions of the right name that take nothing and return a bool', () => {
    expect(properties(contract('Prop'))).toEqual(['property_small()', 'echidna_fine()'])
  })
  const all = [
    contract('Prop'),
    contract('Plain', { abi: [fn('poke')] }),
    contract('NeedsArgs', { abi: [...abi, { type: 'constructor', inputs: [{ name: 'x', type: 'uint256' }], stateMutability: 'nonpayable' }] }),
    contract('Abstract', { bytecode: '0x' }),
    contract('Lib', { kind: 'library' }),
    contract('Deploy', { source: 'script/Deploy.s.sol', test: true }),
    contract('ATest', { source: 'test/A.t.sol', test: true, abi: [fn('setUp'), fn('test_a')] }),
    contract('Harness', { source: 'test/Harness.t.sol', test: true }),
    contract('StudioReplay'),
  ]
  it('needs a property and a constructor without arguments', () => {
    expect(targets(all, 'property').map((c) => c.name)).toEqual(['Harness', 'Prop'])
  })
  it('takes any such contract for assertions, but no Forge test', () => {
    expect(targets(all, 'assertion').map((c) => c.name)).toEqual(['Harness', 'Prop', 'Plain'])
  })
})

describe('calls from literals', () => {
  it('reads numbers, booleans and addresses, also with casts', () => {
    expect(sent('add', ['1_000'])).toEqual([1000n])
    expect(sent('add', ['0xff'])).toEqual([255n])
    expect(sent('signed', ['int8(-128)', 'false', '0x00a329c0648769a73afac7f9381e08fb43dbea72'])).toEqual([-128, false, '0x00a329c0648769A73afAc7F9381E08FB43dBEA72'])
  })
  it('reads bytes and strings, whatever is in them', () => {
    expect(sent('raw', ['0x12345678', 'hex"00ff"', '"a, b) \\"c\\" é\\n"'])).toEqual(['0x12345678', '0x00ff', 'a, b) "c" é\n'])
    // Fewer bytes than the type holds are padded on the right, as Solidity does.
    expect(sent('raw', ['hex"ab"', '"\\x00A"', '""'])).toEqual(['0xab000000', '0x0041', ''])
  })
  it('reads arrays and structs', () => {
    expect(sent('lists', ['[1, 2, 3]', '[[1,2],[3,4]]', '["x]", "y,"]'])).toEqual([[1n, 2n, 3n], [[1, 2], [3, 4]], ['x]', 'y,']])
    expect(sent('lists', ['[]', '[]', '[]'])).toEqual([[], [], []])
    expect(sent('pairs', ['(5, "hi")', '[(6, ""), (7, "z")]'])).toEqual([{ a: 5n, note: 'hi' }, [{ a: 6n, note: '' }, { a: 7n, note: 'z' }]])
  })
  it('refuses what it cannot read rather than guessing', () => {
    expect(() => sent('add', ['twelve'])).toThrow()
    expect(() => sent('add', ['1 2'])).toThrow()
    expect(() => sent('add', ['[1]'])).toThrow(/uint256/)
    expect(() => sent('add', [])).toThrow(/1 parameters, not 0/)
    expect(() => calldata(contract('Prop'), step('nothing()', []))).toThrow(/no function/)
  })
})

describe('the Forge test', () => {
  const broken: FuzzTest = {
    name: 'property_small()', status: 'failed', reason: null,
    sequence: [step('add(uint256)', ['999'], { blocks: 2, time: 100 }), step('', [], { blocks: 1, time: 5 }), step('add(uint256)', ['600'], { value: '7', sender: '0x0000000000000000000000000000000000020000' })],
  }
  const repeat = { tool: 'medusa' as const, mode: 'property' as const, contract: contract('Prop'), testDir: 'test' }
  it('deploys, sends every call as its sender, lets time pass and asserts the property', () => {
    const { code, test } = sequenceTest(repeat, broken)
    expect(test).toBe('test_medusa_property_small')
    expect(code).toContain('import {Prop} from "../src/Prop.sol";')
    expect(code).toContain('contract PropSequenceTest is Test {')
    expect(code).toContain('vm.prank(address(0x30000), address(0x30000));\n        Prop target = new Prop();')
    // Block 1 at time 1, then 2 blocks and 100 s, then 1 and 5.
    expect([...code.matchAll(/vm\.(roll|warp)\((\d+)\)/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual(['roll 1', 'warp 1', 'roll 3', 'warp 101', 'roll 4', 'warp 106'])
    expect(code).toContain('vm.deal(address(0x20000), uint256(type(uint128).max) + 7);\n        vm.prank(address(0x20000), address(0x20000));\n        (ok,) = address(target).call{value: 7}(hex"1003e2d2')
    expect(code).toContain('vm.prank(address(0x10000), address(0x10000));\n        assertTrue(target.property_small(), "property_small() is false");')
  })
  it('puts the contract where Echidna has it, at Echidna’s time', () => {
    const { code } = sequenceTest({ ...repeat, tool: 'echidna' }, broken)
    expect(code).toContain('deployCodeTo("src/Prop.sol:Prop", 0x00a329c0648769A73afAc7F9381E08FB43dBEA72);')
    expect(code).toContain('vm.roll(4370000);')
    expect(code).toContain('vm.warp(1524786092);')
    expect(code).toContain('uint256(0xffffffff) + 7')
  })
  it('lets the last call fail as it did where an assert broke, and checks no property', () => {
    const t: FuzzTest = { name: 'add(uint256)', status: 'failed', reason: null, sequence: [step('add(uint256)', ['1']), step('add(uint256)', ['2'])] }
    const { code } = sequenceTest({ ...repeat, mode: 'assertion' }, t)
    expect(code.match(/\(ok,\) =/g)).toHaveLength(1)
    expect(code).toContain('(ok, ret) = address(target).call')
    expect(code).toContain('revert(add(ret, 32), mload(ret))')
    expect(code).not.toContain('assertTrue')
  })
  it('asserts right after deployment when no call is needed', () => {
    const { code } = sequenceTest(repeat, { ...broken, sequence: [] })
    expect(code).not.toContain('bool ok')
    expect(code).toContain('assertTrue(target.property_small()')
  })
  it('keeps the import apart from names the test already has', () => {
    const proof = proofOf(repeat, broken, 'F-03')
    expect([proof.path, proof.contract, proof.test, proof.shows]).toEqual([`${repeat.testDir}/audit/F03.t.sol`, 'F03Proof', 'test_F03', 'fails'])
    expect(proof.code).toContain(`from "../../${repeat.contract.source}";`)
    expect(proof.code).toContain('contract F03Proof is Test {\n    function test_F03() public {')
    expect(sequenceTest({ ...repeat, contract: contract('Test') }, broken).code).toContain('import {Test as Target} from')
  })
  it('imports from wherever the test folder is', () => {
    expect(relative('test', 'src/Prop.sol')).toBe('../src/Prop.sol')
    expect(relative('test/', 'test/Prop.sol')).toBe('./Prop.sol')
    expect(relative('src/test', 'src/a/Prop.sol')).toBe('../a/Prop.sol')
  })
  it('has a temporary form for the debugger', () => {
    const r = replayOf({ ...repeat, testDir: 'test/' }, broken)
    expect(r.path).toBe('test/StudioReplay.t.sol')
    expect(r.code).toContain('contract StudioReplay is Test {')
  })
})

describe('words for results', () => {
  const t = (status: FuzzTest['status']): FuzzTest => ({ name: 'property_small()', status, reason: null, sequence: [] })
  it('never calls what held proven', () => {
    expect(verdict(t('passed'), 12345).word).toBe('Not broken in 12,345 calls')
    expect(verdict(t('passed'), 1).word).toBe('Not broken in 1 call')
    expect(verdict(t('passed'), 0).word).toBe('Not judged')
    expect(verdict(t('error'), 9).word).toBe('Not judged')
    expect(verdict(t('failed'), 0).word).toBe('Broken')
  })
  it('says what was sent and how long passed', () => {
    expect(valueText('7')).toBe('7 wei')
    expect(valueText('1500000000000000000')).toBe('1.5 ETH')
    expect(passed(step('', [], { time: 5, blocks: 1 }))).toBe('5 s and 1 block')
    expect(passed(step('', []))).toBe('')
  })
  it('writes the sequence into a finding and the verdict into a report', () => {
    const failed: FuzzTest = { ...t('failed'), sequence: [step('add(uint256)', ['999'], { time: 3 })] }
    const f = finding({ tool: 'echidna', mode: 'property', contract: contract('Prop'), testDir: 'test' }, failed)
    expect(f).toMatchObject({ title: 'Prop.property_small() is broken', file: 'src/Prop.sol', origin: 'echidna: Prop.property_small()' })
    expect(f.description).toContain('1. add(999) from 0x0000000000000000000000000000000000010000, after 3 s')
    const report = fuzzReport({ tool: 'echidna', contract: 'Prop', source: 'src/Prop.sol', mode: 'property', seconds: 1, workers: 1, sequence: 1, corpus: false }, '2.4.0', 0, { stopped: false, calls: 2, seconds: 1, coverage: null, corpus: null, lcov: null, tests: [t('passed')] })
    expect(report.tests[0].verdict).toBe('Not broken in 2 calls')
  })
})
