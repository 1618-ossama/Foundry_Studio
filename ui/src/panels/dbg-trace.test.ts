import { describe, expect, it } from 'vitest'
import type { Hex } from 'viem'
import type { StructLog } from '../types'
import { explain } from './dbg-explain'
import { assemble } from '../lib/evm'
import { analyse, failureStep, readItems, sample } from './dbg-trace'

const ROOT: Hex = '0x00000000000000000000000000000000000000aa'
const addr = (n: string): Hex => `0x${n.padStart(40, '0')}`
const hex = (n: number | bigint) => `0x${n.toString(16)}` as Hex
type Raw = [op: string, depth: number, gas: number, gasCost: number, stack?: (number | bigint)[], extra?: Partial<StructLog>]
const trace = (steps: Raw[], returnValue: Hex = '0x', memory = false) => {
  const structLogs: StructLog[] = steps.map(([op, depth, gas, gasCost, stack = [], extra], pc) => ({ pc, op, depth, gas, gasCost, stack: stack.map(hex), ...(memory ? { memory: [] } : {}), ...extra }))
  return analyse({ gas: 0, failed: true, returnValue, structLogs }, { to: ROOT, input: '0x', value: 0n }, memory)
}
// CALL(gas, to, value, …): the address is second from the top.
const CALL = [0, 0, 0, 0, 0, 0xbb, 5000]
const DELEGATE = [0, 0, 0, 0, 0xcc, 5000]

/** The test calls bb, which delegates to cc, which fails after a long loop; steps are missing before 0, 1 and 2. */
const trimmed = () => trace([
  ['CALL', 1, 9000, 5100, CALL, { gap: 40, usedBefore: 100, entered: 5000 }],
  ['DELEGATECALL', 2, 4000, 2100, DELEGATE, { gap: 7, usedBefore: 1200, entered: 2000 }],
  ['SLOAD', 3, 900, 100, [1], { gap: 300, usedBefore: 4400 }],
  ['REVERT', 3, 800, 0, [4, 0]],
  ['REVERT', 2, 2700, 0, [4, 0], {}],
  ['REVERT', 1, 6600, 0, [4, 0]],
], '0xdeadbeef')

describe('a trace with steps left out', () => {
  it('knows whose code and storage every frame runs', () => {
    const { frames, frameOf, steps } = trimmed()
    expect(frames.map((f) => [f.type, f.parent, f.codeAddress, f.storageAddress, f.start, f.end])).toEqual([
      ['CALL', -1, ROOT, ROOT, 0, 5],
      ['CALL', 0, addr('bb'), addr('bb'), 1, 4],
      ['DELEGATECALL', 1, addr('cc'), addr('bb'), 2, 3],
    ])
    expect([...frameOf]).toEqual([0, 1, 2, 2, 1, 0])
    expect(steps[2].storageAddress).toBe(addr('bb'))
    expect(frames.map((f) => !!f.partial)).toEqual([true, true, true])
    expect(frames.every((f) => f.rolledBack)).toBe(true)
  })

  it('counts gas per call and in total from what the backend says was used', () => {
    const { steps, used } = trimmed()
    expect(steps[0].selfGas).toBe(100)
    expect(steps[1].selfGas).toBe(100)
    expect([...used]).toEqual([200, 1300, 4500, 4500, 4500, 4500])
  })

  it('does not take a return value for known without memory', () => {
    const { frames } = trimmed()
    expect(frames[2].output).toBeUndefined()
    expect(frames[2].outputSize).toBe(4)
    expect(frames[0].output).toBe('0xdeadbeef')
  })

  it('finds the failure in the innermost frame by the size of what is passed on', () => {
    expect(failureStep(trimmed(), () => true)).toBe(3)
  })

  it('knows what a call was given from what its code read of it', () => {
    // f(5) and g(5, …), whose second word is never read.
    const SELECTOR = 0x11223344n << 224n
    const call = (size: number) => ['CALL', 1, 9000, 5000, [0, 0, size, 0, 0, 0xbb, 5000]] as Raw
    const { frames } = trace([
      call(36), ['CALLDATALOAD', 2, 900, 3, [0]], ['PUSH1', 2, 897, 3, [SELECTOR]], ['CALLDATALOAD', 2, 894, 3, [SELECTOR, 4]], ['STOP', 2, 890, 0, [SELECTOR, 5]],
      call(68), ['CALLDATALOAD', 2, 900, 3, [0]], ['PUSH1', 2, 897, 3, [SELECTOR]], ['CALLDATALOAD', 2, 894, 3, [SELECTOR, 4]], ['STOP', 2, 890, 0, [SELECTOR, 5]],
      call(0), ['STOP', 2, 900, 0], ['STOP', 1, 100, 0],
    ])
    expect(frames.slice(1).map((f) => [f.input, f.selector])).toEqual([[`0x11223344${'5'.padStart(64, '0')}`, undefined], [undefined, '0x11223344'], ['0x', undefined]])
  })

  it('says where steps are missing, and what a kept call forwarded', () => {
    const { steps } = trimmed()
    expect(explain(steps, 0, () => 'B')).toBe('40 steps before this one are left out. CALL calls B with 0 bytes of calldata, forwarding 5,000 gas (100 gas)')
  })
})

describe('since Glamsterdam', () => {
  const says = (steps: Raw[], i = 0) => explain(trace(steps).steps, i, () => 'B')
  it('says what of a price is for new state', () => {
    const write = (gas: number, cost: number, state?: number): Raw[] => [['SSTORE', 1, 200_000, gas, [5, 1], state ? { stateGasCost: state } : {}], ['STOP', 1, 200_000 - cost, 0]]
    expect(says(write(12_100, 110_020, 97_920))).toBe('SSTORE writes 5 to slot 0x1 (cold, a new slot: 110,020 gas, of which 97,920 for new state)')
    expect(says(write(12_100, 12_100))).toBe('SSTORE writes 5 to slot 0x1 (cold, first change in this transaction: 12,100 gas)')
    expect(says(write(22_100, 22_100))).toBe('SSTORE writes 5 to slot 0x1 (cold, zero to non-zero: 22,100 gas)')
    expect(says(write(100, -97_820, -97_920))).toBe('SSTORE writes 5 to slot 0x1 (100 gas). The slot was new in this transaction, so the 97,920 gas for new state come back')
  })

  it('names the items of a deep instruction from the code', async () => {
    const stack = Array.from({ length: 20 }, (_, n) => 20 - n)
    const code = assemble('DUPN 17\nSWAPN 18\nEXCHANGE 1 19\nSTOP')
    const run = trace([['DUPN', 1, 100, 3, stack], ['SWAPN', 1, 97, 3, stack], ['EXCHANGE', 1, 94, 3, stack], ['STOP', 1, 91, 0, stack]])
    run.steps.forEach((s, n) => (s.pc = n * 2))
    await readItems(run, () => code)
    expect(run.steps.slice(0, 3).map((_, n) => explain(run.steps, n, () => ''))).toEqual([
      'DUPN copies stack item 17 (17) to the top', 'SWAPN exchanges 1 on top with 19 at position 19', 'EXCHANGE exchanges 2 at position 2 with 20 at position 20',
    ])
  })

  it('draws a total that falls', () => {
    const used = Float64Array.from({ length: 10_000 }, (_, i) => i + (i === 5_001 ? 97_920 : 0))
    const points = sample(used)
    expect(points.length).toBeLessThanOrEqual(1502)
    expect(points).toContainEqual([5_001, 102_921])
    expect([points[0], points.at(-1)]).toEqual([[0, 0], [9_999, 9_999]])
    expect(points.every(([x], n) => !n || x > points[n - 1][0])).toBe(true)
  })
})
