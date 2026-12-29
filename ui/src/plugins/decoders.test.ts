import { parseAbi } from 'viem'
import { expect, test, vi } from 'vitest'
import example from '../../../examples/plugins/hello-studio/plugin.json'
import { decodeCall, decodeLog, decodeRevert } from '../lib/abi'
import { validateLesson } from '../panels/learn-types'
import { useStore } from '../store'
import type { Contract } from '../types'
import { compileDecoders } from './decoders'
import { candidates, decodeCallAt, usePlugins } from './registry'

// The store reaches the backend through the window, which these tests have not.
vi.mock('../backend', () => ({ trust: {}, confirmation: {} }))

const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'

test('the example decoders name an address and decode its calls and events', () => {
  const c = compileDecoders([{ id: 'hello', decoders: example.decoders }])
  expect(c.problems).toEqual({})
  expect(c.labels[WETH.toLowerCase()]).toEqual({ name: 'WETH9', plugin: 'hello' })
  const abis = c.byAddress[WETH.toLowerCase()]
  // Selector and topic as cast prints them.
  expect(decodeCall(`0x2e1a7d4d${'5'.padStart(64, '0')}`, abis)).toEqual({ name: 'withdraw', contract: 'WETH9', args: [{ name: 'wad', type: 'uint256', value: '5' }] })
  const topics = ['0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c', `0x${'11'.repeat(20).padStart(64, '0')}`] as `0x${string}`[]
  expect(decodeLog({ topics, data: `0x${'9'.padStart(64, '0')}` }, abis)?.args.map((a) => a.value)).toEqual(['0x1111111111111111111111111111111111111111', '9'])
})

test('errors and JSON items work without an address; bad entries are reported and skipped', () => {
  const c = compileDecoders([{ id: 'p', decoders: [{ name: 'Vault', addresses: [], abi: [
    { type: 'error', name: 'Locked', inputs: [{ name: 'until', type: 'uint256' }] },
    'not a signature',
    { type: 'function', name: 'safe‮', inputs: [] },
    { type: 'event', name: 'E', inputs: [{ name: '<b>', type: 'uint256' }] },
    { type: 'constructor', inputs: [] },
  ] }] }])
  expect(c.problems.p).toHaveLength(4)
  expect(c.generic).toHaveLength(1)
  // cast sig 'Locked(uint256)'
  expect(decodeRevert(`0x032bc66b${'7'.padStart(64, '0')}`, c.generic)).toBe('Locked(7), by the plugin p')
  expect(c.labels).toEqual({})
})

test('the first plugin keeps the name of an address', () => {
  const d = (name: string) => [{ name, addresses: [WETH], abi: ['function deposit()'] }]
  const c = compileDecoders([{ id: 'a', decoders: d('First') }, { id: 'b', decoders: d('Second') }])
  expect(c.labels[WETH.toLowerCase()].name).toBe('First')
  expect(c.byAddress[WETH.toLowerCase()].map((x) => x.name)).toEqual(['First', 'Second'])
  expect(decodeRevert('0xdeadbeef', c.generic)).toBeUndefined()
})

const ROUTER = `0x${'ab'.repeat(20)}`
const abiOf = (name: string, ...signatures: string[]) => ({ name, abi: parseAbi(signatures), bytecode: '0x', deployedBytecode: '0x' }) as unknown as Contract
const transfer = `0xa9059cbb${'1'.padStart(64, '0')}${'5'.padStart(64, '0')}` as const

test('what an address is known to be decodes first, then the project, then a plugin that knows the address', () => {
  const sig = 'function transfer(address to, uint256 amount)'
  useStore.setState({ contracts: [abiOf('Mine', sig), abiOf('Deployed', sig)] })
  usePlugins.setState({ decoded: compileDecoders([{ id: 'p', decoders: [
    { name: 'Router', addresses: [ROUTER], abi: [sig, 'function swap(uint256 amount)'] },
    { name: 'Anywhere', addresses: [], abi: [sig] },
  ] }]) })
  const names = candidates(ROUTER, { [ROUTER]: { name: 'x', contract: 'Deployed' } }).map((c) => c.name)
  expect(names.slice(0, 3)).toEqual(['Deployed', 'Mine', 'Deployed'])
  expect(names[3]).toBe('Router')
  expect(names.indexOf('Token')).toBeGreaterThan(3) // a lab
  expect(names.at(-1)).toBe('Anywhere')
  expect(decodeCallAt(ROUTER, transfer, {})?.contract).toBe('Mine')
  // Nothing of the project has `swap`, so the plugin's ABI is used.
  expect(decodeCallAt(ROUTER, `0x94b918de${'5'.padStart(64, '0')}`, {})?.contract).toBe('Router')
})

test('a contract found by the selector alone is a guess; one the address is known to be is not', () => {
  useStore.setState({ contracts: [abiOf('Mine', 'function transfer(address to, uint256 amount)')] })
  usePlugins.setState({ decoded: compileDecoders([]) })
  const unknown = decodeCallAt(ROUTER, transfer, {})!
  expect(unknown.guess).toBe('The name of the function comes from the ABI of Mine. Which contract is at this address is not known.')
  expect(unknown.args.map((a) => a.value)).toEqual(['0x0000000000000000000000000000000000000001', '5'])
  expect(decodeCallAt(ROUTER, transfer, { [ROUTER]: { name: 'Alice' } })?.guess).toBeDefined()
  expect(decodeCallAt(ROUTER, transfer, { [ROUTER]: { name: 'token', contract: 'Mine' } })?.guess).toBeUndefined()
  usePlugins.setState({ decoded: compileDecoders([{ id: 'evil', decoders: [{ name: 'Router', addresses: [], abi: ['function swap(uint256 amount)'] }] }]) })
  expect(decodeCallAt(ROUTER, `0x94b918de${'5'.padStart(64, '0')}`, {})?.guess).toContain('the ABI “Router” of the plugin evil')
})

test('a plugin lesson with a character that reorders text is refused, naming the field', () => {
  const lesson = { id: 'a', topic: 't', title: 'x\u202ey', summary: 's', steps: [{ title: 't', text: 'line\nline' }] }
  expect(() => validateLesson(lesson)).toThrow('lesson.title holds invisible')
  expect(() => validateLesson({ ...lesson, title: 'fine' })).not.toThrow()
})
