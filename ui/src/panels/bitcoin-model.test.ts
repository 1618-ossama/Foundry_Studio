import { describe, expect, it } from 'vitest'
import * as m from './bitcoin-model'

const out = (n: number, value: number, address = `a${n}`): m.RawOut => ({ n, value, scriptPubKey: { hex: '', asm: '', type: 'witness_v0_keyhash', address } })
const tx = (txid: string, vin: m.RawIn[], vout: m.RawOut[], height: number | null = 1): m.Tx => ({ txid, hex: '', vsize: 100, weight: 400, version: 2, locktime: 0, vin, vout, height })
const from = (txid: string, vout: number, value: number): m.RawIn => ({ txid, vout, sequence: 0xfffffffd, prevout: { generated: false, height: 1, value, scriptPubKey: out(0, value).scriptPubKey } })
const reward: m.RawIn = { coinbase: '01', sequence: 0xffffffff }

describe('amounts', () => {
  it('are exact', () => {
    expect([m.sats(0.1 + 0.2), m.sats(20999999.9769), m.parseBtc('0.29'), m.parseBtc('1'), m.parseBtc('0,00000001'), m.amount(29_000_000)]).toEqual([30_000_000, 2_099_999_997_690_000, 29_000_000, 100_000_000, 1, '0.29000000'])
    expect([m.btc(150_000_000), m.btc(1), m.btc(0), m.btc(-5)]).toEqual(['1.5', '0.00000001', '0', '−0.00000005'])
    for (const bad of ['', '-1', '1.123456789', 'x', '1e8', '.5']) expect(() => m.parseBtc(bad), bad).toThrow()
  })
})

describe('the graph', () => {
  const chain = [tx('r1', [reward], [out(0, 50)]), tx('r2', [reward], [out(0, 50)]), tx('t1', [from('r1', 0, 50)], [out(0, 10, 'alice'), out(1, 39.9999, 'miner')]), tx('t2', [from('t1', 0, 10)], [out(0, 9.999, 'bob')], null)]
  const g = m.flow(chain, (a) => ({ alice: 'Alice', bob: 'Bob', miner: 'Miner' })[a!])
  it('leaves out rewards nobody touched, and shows unspent coins with their owner', () => {
    expect(g.nodes.map((n) => n.id)).toEqual(['r1', 't1', 't1:1', 't2', 't2:0'])
    expect(g.nodes.filter((n) => n.kind === 'coin').map((n) => [n.owner, n.title, n.waiting])).toEqual([['Miner', '39.9999 BTC', false], ['Bob', '9.999 BTC', true]])
    expect(g.edges.map((e) => `${e.from}>${e.to}`)).toEqual(['r1>t1', 't1>t1:1', 't1>t2', 't2>t2:0'])
  })
  it('works out fees', () => expect([m.feeOf(chain[0]), m.feeOf(chain[2]), m.rate(10_000, 100)]).toEqual([0, 10_000, 100]))
})

it('explains refusals', () => {
  expect(m.explain('insufficient fee, rejecting replacement')).toMatch(/higher fee/)
  expect(m.explain('bad-txns-inputs-missingorspent')).toMatch(/already been spent/)
  expect(m.explain('whatever')).toMatch(/refuses/)
})
