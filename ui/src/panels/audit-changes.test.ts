import { describe, expect, it } from 'vitest'
import type { Contract } from '../types'
import { about, callers, compare, interfaceChanges, keep, parseKept, reading, since, storageChanges, toRead, touched, type Change, type Variable } from './audit-changes'
import type { Issue, Surface } from './audit-model'

const VAULT = `// SPDX-License-Identifier: MIT
import {A} from "./A.sol";
interface IAsk { function ask() external; }
contract Vault {
    uint256 total;
    modifier open() { require(total > 0); _; }
    constructor() { total = 1; }
    function put(uint256 x) external { total += x; }
    function take(uint256 x) external open { total -= x; }
    function long(uint256 x) internal { for (uint256 i; i < x; i++) { total += i; } }
}
function free(uint256 x) pure returns (uint256) { return x; }
`
const said = (all: Change[]) => all.filter((c) => c.fate !== 'same').map((c) => `${c.fate} ${c.was ? `${c.was.file}:${c.was.id}` : ''}${c.was && c.now && (c.was.id !== c.now.id || c.was.file !== c.now.file) ? ` > ${c.now.file}:${c.now.id}` : c.was ? '' : `${c.now!.file}:${c.now!.id}`}`)

describe('two versions of the code', () => {
  const to = (after: string, file = 'src/V.sol') => compare({ 'src/V.sol': VAULT }, { [file]: after })
  it('says nothing of what only moved within its file, and of comments', () => {
    const all = to(VAULT.replace('contract Vault', '// A new comment.\n\n/* and\none more */\ncontract Vault').replace('{ total += x; }', '{\n        total += x; // more\n    }'))
    expect(said(all)).toEqual([])
    expect(all.map((c) => c.now!.id).sort()).toEqual(['', 'IAsk', 'Vault', 'Vault.constructor', 'Vault.long(uint256)', 'Vault.open', 'Vault.put(uint256)', 'Vault.take(uint256)', 'free(uint256)'])
  })
  it('names what changed, appeared and went away', () => {
    const after = VAULT.replace('total -= x;', 'total -= x + 1;').replace('    constructor() { total = 1; }\n', '').replace('function free', 'function other(bool y) pure returns (bool) { return y; }\nfunction free').replace('uint256 total;', 'uint256 total;\n    address owner;')
    expect(said(to(after))).toEqual(['changed src/V.sol:Vault', 'changed src/V.sol:Vault.take(uint256)', 'new src/V.sol:other(bool)', 'gone src/V.sol:Vault.constructor'])
  })
  it('recognises code under another name, with other parameters and in another file', () => {
    expect(said(to(VAULT.replaceAll('put(uint256 x)', 'put(uint128 x)')))).toEqual(['changed src/V.sol:Vault.put(uint256) > src/V.sol:Vault.put(uint128)'])
    // Without its name it is the same only if it says so itself.
    expect(said(to(VAULT, 'contracts/Vault.sol'))).toEqual(['moved src/V.sol:IAsk > contracts/Vault.sol:IAsk', 'moved src/V.sol:Vault > contracts/Vault.sol:Vault', 'moved src/V.sol:Vault.open > contracts/Vault.sol:Vault.open', 'moved src/V.sol:Vault.constructor > contracts/Vault.sol:Vault.constructor', 'moved src/V.sol:Vault.put(uint256) > contracts/Vault.sol:Vault.put(uint256)', 'moved src/V.sol:Vault.take(uint256) > contracts/Vault.sol:Vault.take(uint256)', 'moved src/V.sol:Vault.long(uint256) > contracts/Vault.sol:Vault.long(uint256)', 'moved src/V.sol:free(uint256) > contracts/Vault.sol:free(uint256)'])
    // A function that went to another contract.
    const split = VAULT.replace(/ {4}function long.*\n/, '').replace('function free', `contract Base {\n${/ {4}function long.*\n/.exec(VAULT)![0]}}\nfunction free`)
    expect(said(to(split))).toEqual(['new src/V.sol:Base', 'moved src/V.sol:Vault.long(uint256) > src/V.sol:Base.long(uint256)'])
  })
  it('does not guess where two would do', () => {
    const two = (body: string) => ({ 'a.sol': `contract A { function f() external { ${body} } }`, 'b.sol': `contract B { function f() external { ${body} } }` })
    expect(said(compare(two('x;'), { 'c.sol': 'contract C { function f() external { x; } }' }))).toEqual(['new c.sol:C', 'new c.sol:C.f()', 'gone a.sol:A', 'gone a.sol:A.f()', 'gone b.sol:B', 'gone b.sol:B.f()'])
  })
  it('knows which lines are new, and what runs them', () => {
    const all = to(VAULT.replace('total -= x;', 'total -= 1;'))
    const on = touched(all, 'src/V.sol')!, line = (s: string) => VAULT.split('\n').findIndex((l) => l.includes(s)) + 1
    expect([on(line('function take')), on(line('function put')), on(line('uint256 total')), on(1), on(99)]).toEqual([true, false, false, false, false])
    expect(touched(to(VAULT), 'src/V.sol')).toBeUndefined()
    const take = all.find((c) => c.fate === 'changed')!
    const entry = (signature: string, reach: string[]) => ({ signature, reach }) as Surface['entries'][number]
    const surface = [{ name: 'Vault', entries: [entry('take(uint256)', ['src/V.sol:9', 'src/V.sol:6']), entry('put(uint256)', ['src/V.sol:8'])] }, { name: 'Child', entries: [entry('take(uint256)', ['src/V.sol:9'])] }] as Surface[]
    expect([callers(take.now!, surface), callers(take.now!)]).toEqual([['Vault.take(uint256)', 'Child.take(uint256)'], []])
    const issue = (id: string, file: string, where: string, status = 'open') => ({ id, file, status, anchor: { in: where } }) as Issue
    expect(about(take, [issue('F-1', 'src/V.sol', 'Vault.take(uint256)'), issue('F-2', 'src/V.sol', 'Vault'), issue('F-3', 'src/W.sol', 'Vault.take(uint256)'), issue('F-4', 'src/V.sol', 'Vault.take(uint256)', 'rejected')]).map((i) => i.id)).toEqual(['F-1'])
  })
})

it('lists what there is to read in the contracts in scope', () => {
  const files = { 'src/V.sol': VAULT, 'src/W.sol': 'contract W { uint256 a; }\ncontract Not { uint256 b; }' }
  expect(reading(['src/W.sol:W', 'src/V.sol:Vault', 'src/Gone.sol:G'], files).map((g) => [g.file, g.name, g.pieces.map((p) => p.id)])).toEqual([
    ['src/V.sol', 'Vault', ['Vault', 'Vault.open', 'Vault.constructor', 'Vault.put(uint256)', 'Vault.take(uint256)', 'Vault.long(uint256)']],
    ['src/V.sol', '', ['free(uint256)']],
    ['src/W.sol', 'W', ['W']],
  ])
})

it('leaves out of that what does not run', () => {
  expect(toRead('a.sol', VAULT).map((p) => p.id)).not.toContain('IAsk')
  expect(toRead('a.sol', 'library L { function f(address payable to, uint256[] calldata a) internal {} }')[1].id).toBe('L.f(address,uint256[])')
})

describe('storage and interface', () => {
  const v = (name: string, slot: number, type = 'uint256', offset = 0): Variable => ({ name, slot: String(slot), offset, type })
  const storage = (before: Variable[], after: Variable[], id = 'src/V.sol:V') => storageChanges({ 'src/V.sol:V': { storage: before, interface: [] } }, { [id]: { storage: after, interface: [] } }).map((s) => `${s.danger ? '!' : ''}${s.what}`)
  it('tells what an upgrade would read wrongly from what is harmless', () => {
    const was = [v('a', 0), v('b', 1, 'address'), v('c', 1, 'bool', 20)]
    expect(storage(was, was)).toEqual([])
    expect(storage(was, [...was, v('d', 2)])).toEqual(['`d` is new at slot 2'])
    expect(storage(was, [v('x', 0), v('a', 1), v('b', 2, 'address'), v('c', 2, 'bool', 20)])).toEqual(['!`a` was at slot 0 and is at slot 1', '!`b` was at slot 1 and is at slot 2', '!`c` was at slot 1, byte 20 and is at slot 2, byte 20', '`x` is new at slot 0'])
    expect(storage(was, [v('a', 0, 'uint128'), v('owner', 1, 'address'), v('c', 1, 'bool', 20)])).toEqual(['!`a` at slot 0 was `uint256` and is `uint128`', '`b` at slot 1 is called `owner` now'])
    expect(storage(was, [v('a', 0)])).toEqual(['!`b` is gone from slot 1', '!`c` is gone from slot 1, byte 20'])
    // Two of one type that changed places hold each other's values.
    expect(storage([v('a', 0), v('b', 1)], [v('b', 0), v('a', 1)])).toEqual(['!`a` was at slot 0 and is at slot 1', '!`b` was at slot 1 and is at slot 0'])
    // Room that was left free is there to be used.
    expect(storage([v('a', 0), v('__gap', 1, 'uint256[50]')], [v('a', 0), v('b', 1), v('__gap', 2, 'uint256[49]')])).toEqual(['`__gap` was at slot 1 and is at slot 2', '`b` is new at slot 1'])
    expect(storage(was, [v('a', 0)], 'src/sub/V.sol:V')).toHaveLength(2)
  })
  it('compares what can be called', () => {
    const c = (abi: any[]) => ({ source: 'src/V.sol', name: 'V', kind: 'contract', abi }) as unknown as Contract
    const f = (name: string, inputs: string[] = [], stateMutability = 'nonpayable', outputs: string[] = []) => ({ type: 'function', name, stateMutability, inputs: inputs.map((type) => ({ type, name: '' })), outputs: outputs.map((type) => ({ type, name: '' })) })
    const files = { 'src/V.sol': '' }, of = (abi: any[]) => keep('', files, [c(abi)], 0).contracts
    const before = of([f('put', ['uint256'], 'payable'), f('get', [], 'view', ['uint256']), { type: 'event', name: 'Put', inputs: [{ type: 'address', name: 'who', indexed: true }] }, { type: 'constructor', inputs: [], stateMutability: 'nonpayable' }])
    const after = of([f('put', ['uint256']), f('get', [], 'view', ['uint256']), { type: 'error', name: 'No', inputs: [] }, { type: 'receive', stateMutability: 'payable' }])
    expect(interfaceChanges(before, after).map((c) => `${c.contract} ${c.fate} ${c.line}`)).toEqual(['V gone event Put(address)', 'V gone function put(uint256) payable', 'V new error No()', 'V new function put(uint256)', 'V new receive payable'])
    expect(interfaceChanges(before, before)).toEqual([])
  })
})

it('keeps a version and reads it again, unless it is no such file', () => {
  const contract = { source: 'src/V.sol', name: 'V', kind: 'contract', abi: [], storageLayout: { storage: [{ label: 'a', slot: '0', offset: 0, type: 't_uint256' }], types: { t_uint256: { label: 'uint256' } } } } as unknown as Contract
  const kept = keep('abc', { 'src/V.sol': VAULT }, [contract, { ...contract, source: 'lib/X.sol' }], 7)
  expect(kept.contracts).toEqual({ 'src/V.sol:V': { storage: [{ name: 'a', slot: '0', offset: 0, type: 'uint256' }], interface: [] } })
  expect(parseKept(JSON.stringify(kept))).toEqual(kept)
  expect(since(kept, { 'src/V.sol': VAULT }, [contract])).toMatchObject({ label: 'abc', at: 7, storage: [], callable: [] })
  const but = (f: (d: any) => void) => { const d = structuredClone(kept) as any; f(d); return () => parseKept(JSON.stringify(d)) }
  for (const f of [(d: any) => (d.version = 2), (d: any) => (d.files['a.sol'] = 1), (d: any) => (d.files = []), (d: any) => (d.contracts.x = null), (d: any) => (d.contracts['src/V.sol:V'].storage[0].slot = 0), (d: any) => (d.contracts['src/V.sol:V'].interface = 'f'), (d: any) => (d.contracts['src/V.sol:V'].interface = ['f`']), (d: any) => (d.contracts['src/V.sol:V'].storage[0].name = 'a\n## Findings'), (d: any) => delete d.label]) expect(but(f)).toThrow('cannot be read')
  for (const text of ['', 'null', '[]', '{']) expect(() => parseKept(text)).toThrow('cannot be read')
})
