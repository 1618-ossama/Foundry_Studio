import { expect, test } from 'vitest'
import { opcodesOf } from './opcodes'
import { ahead, forgeRules, holds, inForce, today, upgrade, upgradeDate, UPGRADES } from './upgrades'

const MAINNET = 1_800_974_423

test('the rules in force follow the date', () => {
  expect([today(MAINNET - 1).id, today(MAINNET).id]).toEqual(['osaka', 'amsterdam'])
  expect([ahead(MAINNET - 1)?.id, ahead(MAINNET)?.id]).toEqual(['amsterdam', undefined])
  // The test networks went first, and nothing is claimed about other chains.
  expect([inForce(MAINNET - 1, 11155111)?.id, inForce(MAINNET - 1, 560048)?.id, inForce(MAINNET, 10)]).toEqual(['amsterdam', 'amsterdam', undefined])
  expect(upgradeDate(upgrade('amsterdam')!)).toBe('26 January 2027')
})

test('what holds is what the last upgrade with a word on it says', () => {
  expect([holds('code', upgrade('prague')), holds('init', upgrade('osaka')), holds('code', upgrade('amsterdam')), holds('init')]).toEqual([24_576, 49_152, 65_536, 131_072])
  expect([holds('state', upgrade('osaka')), holds('state')?.slot]).toEqual([undefined, 97_920])
  const { byte, slot, account } = holds('state')!
  expect([slot, account]).toEqual([64 * byte, 120 * byte])
})

test('names are those of the tools', () => {
  expect(['Amsterdam', 'Bpo2', 'osaka', 'Bogota', undefined].map((n) => upgrade(n)?.id)).toEqual(['amsterdam', 'osaka', 'osaka', undefined, undefined])
  // solc refuses to compile for a version it calls experimental, but the same code runs under its rules.
  expect([forgeRules('cancun'), forgeRules('amsterdam')]).toEqual([{ evmVersion: 'cancun' }, { hardfork: 'amsterdam' }])
})

test('the opcode table is that of the rules asked for', () => {
  const of = (id: string) => opcodesOf(upgrade(id)!)
  const [before, now] = [of('osaka'), of('amsterdam')]
  const added = now.filter((o) => !before.some((b) => b.code === o.code))
  expect(added.map((o) => `${o.code.toString(16)} ${o.name} ${o.gas}`)).toEqual(['4b SLOTNUM 2', 'e6 DUPN 3', 'e7 SWAPN 3', 'e8 EXCHANGE 3'])
  expect(before.every((o, i) => !i || o.code > before[i - 1].code) && now.length === before.length + 4).toBe(true)
  const gas = (list: typeof now, name: string) => list.find((o) => o.name === name)!.gas
  expect([gas(before, 'CREATE'), gas(now, 'CREATE'), gas(before, 'EXTCODESIZE'), gas(now, 'EXTCODESIZE')]).toEqual([32_000, 12_000, 100, 200])
  // A line that changes an instruction does not change what it takes and gives.
  for (const o of now) {
    const old = before.find((b) => b.code === o.code)
    if (old) expect([o.name, o.inputs, o.outputs]).toEqual([old.name, old.inputs, old.outputs])
  }
  expect(UPGRADES.every((u) => u.id === u.id.toLowerCase() && u.name)).toBe(true)
})
