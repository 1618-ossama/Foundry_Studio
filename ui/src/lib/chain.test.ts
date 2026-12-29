import { beforeEach, expect, test, vi } from 'vitest'
import type { Hex } from 'viem'
import type { RpcTx } from '../types'

const answers = vi.hoisted(() => ({ asked: [] as { method: string; params: any[] }[], of: {} as Record<string, unknown> }))
vi.mock('../backend', () => ({
  trust: {}, confirmation: {}, BackendError: Error,
  call: async (name: string, q: { method: string; params: any[] }) => {
    if (name !== 'rpc.call') return answers.of[name]
    answers.asked.push(q)
    const a = answers.of[q.method]
    if (a instanceof Error) throw a
    return a
  },
}))
const { doubtAbout, partsOf, placeOf, runTool, simulate, traceCall } = await import('./chain')
const { get } = await import('../store')

const base = { hash: '0x01', from: '0xaa', to: '0xbb', input: '0x12', value: '0x0', gas: '0x5208', nonce: '0x0', blockNumber: '0x7', transactionIndex: '0x2', type: '0x2' } as unknown as RpcTx
beforeEach(() => void (answers.asked = []))

test('the place of a transaction carries what changes its gas and what it sees', () => {
  expect(placeOf({ ...base, gasPrice: '0x9', maxFeePerGas: '0x5', maxPriorityFeePerGas: '0x1', accessList: [{}], authorizationList: [] })).toEqual({
    hash: '0x01', block: '0x7', index: '0x2', terms: { maxFeePerGas: '0x5', maxPriorityFeePerGas: '0x1', accessList: [{}] },
  })
  expect(placeOf({ ...base, gasPrice: '0x9' })?.terms).toEqual({ gasPrice: '0x9' })
  expect(placeOf({ ...base, blockNumber: null, transactionIndex: null })).toBeUndefined()
})

test('a call goes to that place, or to the latest state', async () => {
  answers.of = { debug_traceCall: { gas: 1, failed: false } }
  const tx = { from: '0xaa' as Hex, data: '0x34' as Hex }
  await simulate(tx, placeOf({ ...base, gasPrice: '0x9' }))
  await simulate(tx)
  expect(answers.asked.map((a) => a.params)).toEqual([[{ gasPrice: '0x9', ...tx }, '0x7', { limit: 1, txIndex: '0x2' }], [tx, 'latest', { limit: 1 }]])
})

test('a node that cannot repeat the original is noticed', async () => {
  const place = placeOf({ ...base, gasPrice: '0x9' })!
  const node = (trace: unknown) => (answers.of = { eth_getTransactionByHash: base, eth_getTransactionReceipt: { status: '0x1', gasUsed: '0x5208' }, debug_traceCall: trace })
  node({ gas: 21000, failed: false })
  expect(await doubtAbout(place)).toBeUndefined()
  node({ gas: 21000, failed: true })
  expect(await doubtAbout(place)).toContain('it succeeded with 21,000 gas, and unchanged in the same place it fails with 21,000')
  node({ gas: 30000, failed: false })
  expect(await doubtAbout(place)).toContain('succeeds with 30,000')
  node(new Error('no such option'))
  expect(await doubtAbout(place)).toContain('cannot be run')
  answers.of = { eth_getTransactionByHash: null, eth_getTransactionReceipt: null }
  expect(await doubtAbout(place)).toContain('no longer on this chain')
})

const step = (op: string, depth: number, gas: number, gasCost: number) => ({ pc: 0, op, depth, gas, gasCost, stack: [] })
test('how much of a run is recorded is told by gas', () => {
  const logs = [step('PUSH1', 1, 1000, 10), step('CALL', 1, 990, 700), step('ADD', 2, 600, 100), step('ADD', 2, 500, 90)]
  expect(partsOf({ gas: 3000, failed: true, returnValue: '0x', structLogs: logs })).toBe(10)
  expect(partsOf({ gas: 5, failed: true, returnValue: '0x', structLogs: [] })).toBe(Infinity)
})

test('the end is asked for only where the node can be expected to give it', async () => {
  const run = (gas: number) => {
    answers.of = { debug_traceCall: { gas, failed: true, returnValue: '0x', structLogs: [step('ADD', 1, 1000, 100)] }, 'trace.end': { gas, failed: true, returnValue: '0x', structLogs: [], skipped: 7 } }
    return traceCall({ from: '0xaa' })
  }
  expect((await run(300)).skipped).toBe(7)
  const long = await run(30_000)
  expect([long.skipped, long.structLogs.length, !!long.endError]).toEqual([undefined, 1, true])
})

test('only what changes the node makes the views read again', async () => {
  const version = () => get().chainVersion
  const before = version()
  await runTool('cast', ['keccak', 'x'])
  await runTool('cast', ['balance', '0xaa'])
  expect(version()).toBe(before)
  await runTool('cast', ['rpc', 'anvil_setBalance', '0xaa', '0x1'])
  expect(version()).toBe(before + 1)
})
