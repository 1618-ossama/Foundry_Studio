import { decodeFunctionData, parseAbi, toFunctionSignature, type Abi, type AbiFunction } from 'viem'
import { describe, expect, it } from 'vitest'
import type { Contract } from '../types'
import type { FuzzEnded, FuzzStep, FuzzTest } from './fuzz-types'
import { calldata, finding, fuzzReport, passed, proofOf, properties, relative, replayOf, sequenceTest, targets, unfinished, untried, untriedText, valueText, verdict, type Untried } from './tests-fuzzers-model'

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
    contract('OnlyJudges', { abi: abi.filter((f) => f.type === 'function' && f.name === 'property_small') }),
  ]
  it('needs a property and a constructor without arguments', () => {
    expect(targets(all, 'property').map((c) => c.name)).toEqual(['Harness', 'OnlyJudges', 'Prop'])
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
  const word = (s: FuzzTest['status'], calls: number, u?: Untried) => verdict(t(s), calls, 'property', u).word
  it('never calls what held proven', () => {
    expect(word('passed', 12345)).toBe('Not broken in 12,345 calls')
    expect(word('passed', 1)).toBe('Not broken in 1 call')
    expect(word('passed', 0)).toBe('Not judged')
    expect(word('error', 9)).toBe('Not judged')
    expect(word('failed', 0)).toBe('Broken')
  })
  it('says when nothing was tested, as every call reverted', () => {
    const shut = { name: 'put(uint256)', calls: 9, reverts: 9, reason: 'Closed' }, half = { name: 'take()', calls: 9, reverts: 8, reason: 'paused' }
    const idle = { name: 'idle()', calls: 0, reverts: 0, reason: null }
    const of = (functions: FuzzEnded[]) => untried(contract('Prop'), { functions, calls: 99 })
    expect([of([]), of([half, idle])]).toEqual([undefined, undefined])
    expect(of([half, shut])).toEqual({ nothing: false, sure: true, calls: 18, never: [shut] })
    expect(of([shut, idle])).toEqual({ nothing: true, sure: true, calls: 9, never: [shut] })
    expect(word('passed', 9, of([shut, idle]))).toBe('Tested nothing')
    // The property was still looked at after calls that did something.
    expect(word('passed', 18, of([half, shut]))).toBe('Not broken in 18 calls')
    expect(word('failed', 9, of([shut]))).toBe('Broken')
    expect(word('error', 9, of([shut]))).toBe('Not judged')
    expect(untriedText(of([shut])!, 'property', 'medusa')).toBe('Each of the 9 calls reverted, so nothing was tested.')
    expect(untriedText(of([half, shut])!, 'property', 'medusa')).toBe('No call of put(uint256) succeeded, so what it does was not tested.')
    // An assert is about one function, and may come before what reverts.
    const judged = (name: string) => verdict({ ...t('passed'), name }, 18, 'assertion', of([half, shut])).word
    expect([judged('put(uint256)'), judged('take()')]).toEqual(['No call succeeded', 'Not broken in 18 calls'])
    expect(untriedText(of([shut])!, 'assertion', 'medusa')).toBe('No call of put(uint256) succeeded, so asserts after the point where it reverts were never reached.')
  })
  it('claims less where only the lines that ran can tell', () => {
    const changing = parseAbi(['function put(uint256 x)', 'function take()', 'function look() view', 'function property_small() view returns (bool)'])
    const of = (ends: string[], more: Abi = []) => untried(contract('Prop', { abi: [...changing, ...more] }), { functions: null, calls: 9 }, ends)
    expect(of([])).toBeUndefined()
    expect(of(['put(uint256)'])).toEqual({ nothing: false, sure: false, calls: 9, never: [{ name: 'put(uint256)' }] })
    expect(word('passed', 9, of(['put(uint256)']))).toBe('Not broken in 9 calls')
    expect(word('passed', 9, of(['put(uint256)', 'take()']))).toBe('Probably tested nothing')
    // It can be sent money, which nobody counts here.
    expect(of(['put(uint256)', 'take()'], [{ type: 'receive', stateMutability: 'payable' }])!.nothing).toBe(false)
    expect(verdict({ ...t('passed'), name: 'take()' }, 9, 'assertion', of(['take()'])).word).toBe('Probably no call succeeded')
    expect(untriedText(of(['put(uint256)', 'take()'])!, 'property', 'echidna')).toBe('By Echidna’s coverage, no call got to the last statement of put(uint256) and take(), so what they do was probably not tested.')
    expect(untriedText(of(['take()'])!, 'assertion', 'echidna')).toBe('By Echidna’s coverage, no call got to the last statement of take(), so asserts after the point where it reverts were probably never reached.')
  })
  it('sees in Echidna’s coverage which functions no call got to the end of', () => {
    // Recorded from Echidna 2.4.0 on this file.
    const text = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Locked {
    uint256 public total;
    bool open;
    function deposit(uint256 amount) external {
        require(open, "paused");
        total += amount;
    }
    function withdraw(uint256 amount) external { require(open, "paused"); total -= amount; }
    function property_totalIsZero() public view returns (bool) { return total == 0; }
}
contract Half {
    uint256 public total;
    bool open;
    function deposit(uint8 amount) external { total += amount; }
    function withdraw(uint256 amount) external {
        require(open, "paused");
        total -= amount;
    }
    function empty() external {}
    function property_small() public view returns (bool) { return total < 2 ** 200; }
}
`
    const lcov = (lines: number[]) => `TN:\nSF:src/Other.sol\nDA:19,7\nend_of_record\nTN:\nSF:src/L.sol\n${[3, 4, 6, 7, 8, 10, 11, 13, 14, 16, 17, 18, 19, 21, 22].map((n, i) => `DA:${n},${lines[i]}\n`).join('')}end_of_record\n`
    const half = lcov([0, 0, 0, 0, 0, 0, 0, 65, 27, 43, 18, 33, 0, 8, 0]), locked = lcov([60, 26, 18, 33, 0, 51, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    const c = (name: string, more: string[] = []) => contract(name, { source: 'src/L.sol', abi: parseAbi(['function deposit(uint256 amount)', 'function withdraw(uint256 amount)', 'function empty()', 'function total() view returns (uint256)', 'function property_small() view returns (bool)', ...more] as string[]) as Abi })
    expect(unfinished(c('Half'), 'property', text, half)).toEqual(['withdraw(uint256)'])
    // On one line with what ran: nothing can be said about withdraw.
    expect(unfinished(c('Locked'), 'property', text, locked)).toEqual(['deposit(uint256)'])
    // Nor of two functions with that name, without the lines, or about a file that has changed.
    expect(unfinished(c('Half', ['function withdraw(address to)']), 'property', text.replace('    function empty', '    function withdraw(address) external {}\n    function empty'), half)).toEqual([])
    expect(unfinished(c('Half'), 'property', text, null)).toEqual([])
    expect(unfinished(c('Half'), 'property', '', half)).toEqual([])
    // What it inherits is found where it is written, and the nearest counts.
    const derived = `${text}contract Top is Locked, Half {\n    function deposit(uint256) external {\n        a();\n    }\n}\n`
    expect(unfinished(c('Top'), 'property', derived, half)).toEqual(['withdraw(uint256)'])
    expect(unfinished(c('Half'), 'property', text.replace('contract Half', 'contract Half is Half'), half)).toEqual(['withdraw(uint256)'])
    // A view can fail an assert, and change nothing.
    const look = `contract Half {\n    function total() public view returns (uint256) {\n        require(open);\n        return n;\n    }\n}\n`
    const one = 'SF:src/L.sol\nDA:2,1\nDA:3,1\nDA:4,0\nend_of_record'
    expect([unfinished(c('Half'), 'property', look, one), unfinished(c('Half'), 'assertion', look, one)]).toEqual([[], ['total()']])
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
    const report = fuzzReport({ tool: 'echidna', contract: 'Prop', source: 'src/Prop.sol', mode: 'property', seconds: 1, workers: 1, sequence: 1, corpus: false }, '2.4.0', 0, { stopped: false, calls: 2, seconds: 1, coverage: null, corpus: null, lcov: null, functions: null, tests: [t('passed')] }, { nothing: false, sure: false, calls: 2, never: [{ name: 'take()' }] })
    expect(report.tests[0].verdict).toBe('Not broken in 2 calls')
    expect([report.functions, report.neverSucceeded, report.probablyNeverSucceeded]).toEqual([null, [], ['take()']])
  })
})
