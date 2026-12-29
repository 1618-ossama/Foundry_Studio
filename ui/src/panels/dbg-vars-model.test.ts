import { keccak256, toHex, type Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import type { StorageLayout } from '../types'
import { changed, entries, numbers, sentence, shown, sorted, type Variable } from './dbg-vars-model'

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
