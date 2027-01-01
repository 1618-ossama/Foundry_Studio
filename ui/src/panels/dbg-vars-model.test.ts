import { keccak256, toHex, type Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import type { StorageLayout } from '../types'
import { apart, changed, entries, numbers, parting, sentence, shown, sorted, undo, type Variable } from './dbg-vars-model'

const v = (name: string, value: string): Variable => ({ name, value, type: 'uint256', place: null })
const word = (n: bigint | number) => toHex(BigInt.asUintN(256, BigInt(n)), { size: 32 }).slice(2)
const hashed = (key: string, slot: string) => { const data = key + slot; return { data, hash: keccak256(`0x${data}` as Hex) } }

const layout: StorageLayout = {
  storage: [
    { label: 'total', slot: '0', offset: 0, type: 't_uint256' },
    { label: 'balanceOf', slot: '1', offset: 0, type: 't_mapping(t_address,t_uint256)' },
    { label: 'deep', slot: '2', offset: 0, type: 't_mapping(t_bool,t_mapping(t_int8,t_struct(P)))' },
    { label: 'seen', slot: '3', offset: 0, type: 't_mapping(t_bytes32,t_bool)' },
  ],
  types: {
    't_uint256': { encoding: 'inplace', label: 'uint256', numberOfBytes: '32' },
    't_mapping(t_address,t_uint256)': { encoding: 'mapping', label: '', numberOfBytes: '32', key: 't_address', value: 't_uint256' },
    't_mapping(t_bool,t_mapping(t_int8,t_struct(P)))': { encoding: 'mapping', label: '', numberOfBytes: '32', key: 't_bool', value: 't_mapping(t_int8,t_struct(P))' },
    't_mapping(t_int8,t_struct(P))': { encoding: 'mapping', label: '', numberOfBytes: '32', key: 't_int8', value: 't_struct(P)' },
    't_struct(P)': { encoding: 'inplace', label: 'struct P', numberOfBytes: '64' },
    't_mapping(t_bytes32,t_bool)': { encoding: 'mapping', label: '', numberOfBytes: '32', key: 't_bytes32', value: 't_bool' },
  },
}

describe('variables of Foundry’s debugger', () => {
  it('numbers steps over the whole run, those left out included', () => {
    expect(numbers([{}, {}, { gap: 40 }, {}, { gap: 2 }], 100)).toEqual([100, 101, 142, 143, 146])
    expect(numbers([{}, {}])).toEqual([0, 1])
  })

  it('finds where a second run is not the one shown', () => {
    const step = (pc: number, op: string, ...stack: string[]) => ({ pc, op, stack: stack as Hex[] })
    const steps = [step(0, 'PUSH1'), step(2, 'TIMESTAMP', '0x05'), step(3, 'GAS', '0x05', `0x${word(77)}`), step(4, 'CALL', '0x05', '0x4d', '0x2710'), step(5, 'GAS', '0x1'), step(6, 'SWAP1', '0x1', '0x2000')]
    const same = ['0 ', '2 5', '3 4d', '4 2710', '5 1', '6 2000']
    const but = (k: number, line: string) => same.map((l, n) => (n === k ? line : l)).join('\n')
    expect(parting(steps, same.join('\n'))).toBe(-1)
    expect(parting(steps, but(2, '3 4e')), 'another time of the block').toBe(2)
    expect(parting(steps, but(1, '9 5')), 'another place').toBe(1)
    expect(parting(steps, but(0, '0 5')), 'something where there is nothing').toBe(0)
    // What is left is given to a call, where nobody reads it. In a variable it counts.
    expect(parting(steps, but(3, '4 9999'))).toBe(-1)
    expect(parting(steps, but(3, '8 2710'))).toBe(3)
    expect(parting(steps, but(5, '6 9999'))).toBe(5)
    expect(parting(steps, same.slice(0, 4).join('\n')), 'a shorter run').toBe(4)
    expect(parting(steps, '')).toBe(0)
  })

  it('undoes what transactions have changed, the first of them last', () => {
    const a = '0xAa', slot = (n: number) => `0x${word(n)}` as Hex
    const first = { pre: { [a]: { balance: '0x64' as Hex } }, post: { [a]: { balance: '0x5a' as Hex, nonce: 1 }, '0xbb': { balance: '0x5' as Hex, nonce: 1, code: '0x60' as Hex, storage: { [slot(0)]: slot(9) } } } }
    const then = { pre: { [a]: { balance: '0x5a' as Hex, nonce: 1 }, '0xBB': { balance: '0x5' as Hex, nonce: 1, code: '0x60' as Hex, storage: { [slot(0)]: slot(9) } } }, post: { [a]: { nonce: 2 }, '0xBB': { storage: { [slot(1)]: slot(8) } } } }
    const byAddress = (l: ReturnType<typeof undo>) => Object.fromEntries(l.map(({ address, ...x }) => [address.toLowerCase(), x]))
    // Before both, the contract was not there.
    expect(byAddress(undo([first, then]))).toEqual({ '0xaa': { balance: '100', nonce: '0', storage: [] }, '0xbb': { balance: '0', nonce: '0', code: '0x', storage: [[slot(0), slot(0)], [slot(1), slot(0)]] } })
    // Before the second it was, and its code stays as it is.
    expect(byAddress(undo([then]))).toEqual({ '0xaa': { balance: '90', nonce: '1', storage: [] }, '0xbb': { balance: '5', nonce: '1', storage: [[slot(0), slot(9)], [slot(1), slot(0)]] } })
    expect(undo([])).toEqual([])
  })

  it('puts what the project declares before what comes from libraries', () => {
    const all = ['_failed', 'IS_TEST', 'kept', 'vault', 'total', 'balanceOf[0x1].x'].map((n) => v(n, '1'))
    const [mine, theirs] = apart(all, (x) => x.name, ['total', 'vault', 'balanceOf', 'kept'])
    expect(mine.map((x) => x.name)).toEqual(['total', 'vault', 'balanceOf[0x1].x', 'kept'])
    expect(theirs.map((x) => x.name)).toEqual(['_failed', 'IS_TEST'])
  })

  it('names the entries of mappings that the run went to', () => {
    const address = word(0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266n)
    const outer = hashed(word(1), word(2))
    const list = [
      hashed(address, word(1)), hashed(address, word(1)),
      outer, hashed(word(-3), outer.hash.slice(2)),
      hashed(word(0xab), word(3)),
      // Of no mapping, and of an array.
      hashed(word(1), word(0)), { data: word(1), hash: '0x01' as Hex },
    ]
    expect(entries(layout, list)).toEqual(['balanceOf[0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266]', 'deep[true][-3]', `seen[0x${word(0xab)}]`])
    expect(entries(layout, list, 1)).toHaveLength(1)
    expect(entries(undefined, list)).toEqual([])
  })

  it('sorts what has a value from what the run has not touched', () => {
    const answer = {
      at: null,
      seen: { locals: [], why: null, notes: [], state: [v('total', '5'), v('balanceOf', '<mapping; index it with [key]>'), v('seen', '<mapping; index it with [key]>'), v('owner', '<unknown: slot 0x1 has not been read or written yet>'), v('list', '<2 element(s); index it with [i]>')] },
      printed: [{ name: 'balanceOf[1]', found: v('balanceOf[1]', '7'), why: null }, { name: 'seen[1]', found: v('seen[1]', '<unknown: slot 0x9 has not been read or written yet>'), why: null }, { name: 'x', found: null, why: 'no' }],
    }
    const { known, untouched } = sorted(answer)
    expect(known.map((k) => k.name)).toEqual(['total', 'balanceOf[1]', 'list'])
    expect(untouched).toEqual(['seen', 'owner'])
  })

  it('tells values from words about them', () => {
    expect(shown('<unavailable>')).toEqual({ text: 'no value here', real: false })
    expect(shown('<1 element(s); index it with [i]>')).toEqual({ text: '1 element', real: false })
    expect(shown('"<b>"')).toEqual({ text: '"<b>"', real: true })
    expect(shown('<something new>').real).toBe(false)
  })

  it('marks what has changed, and not what has just come up', () => {
    expect([...changed([v('a', '1'), v('b', '2')], [v('a', '1'), v('b', '3'), v('c', '4')])]).toEqual(['b'])
    expect(sentence('no variables in scope')).toBe('No variables in scope.')
  })
})
