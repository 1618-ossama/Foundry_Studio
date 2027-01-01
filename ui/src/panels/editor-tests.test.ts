import { describe, expect, it } from 'vitest'
import { findTests, outcomeOf, outcomes } from './editor-tests'

const source = `// contract Commented { function test_a() public {} }
pragma solidity ^0.8.20;
/* function test_b() public {} */
abstract contract Base is Test {
    function test_inherited() public {}
}
contract Helper { function deposit() external {} }
contract VaultTest is Base {
    string constant S = "function test_inString() public {";
    function setUp() public {}

    function test_one() public {
        if (true) { emit Log("}"); }
    }

    function testFuzz_two(
        uint256 x
    )
        external
        view
    {}

    function test_helper() internal {}
    function _testNot() public {}
    function invariant_solvent() public view {}
}
`

describe('tests in a file', () => {
  it('finds contracts and test functions, not what is in comments and strings', () => {
    expect(findTests(source)).toEqual([{
      name: 'VaultTest', line: 8, endLine: 26, tests: [
        { name: 'test_one', line: 12, endLine: 14 },
        { name: 'testFuzz_two', line: 16, endLine: 21 },
        { name: 'invariant_solvent', line: 25, endLine: 25 },
      ],
    }])
  })

  it('copes with a file that is being typed', () => {
    expect(findTests('contract A { function test_x() public {')).toEqual([{ name: 'A', line: 1, endLine: 1, tests: [{ name: 'test_x', line: 1, endLine: 1 }] }])
    expect(findTests('contract A { /* function test_x() public {}')).toEqual([])
    expect(findTests('')).toEqual([])
  })

  it('takes the latest outcome of each test of this file', () => {
    const run = (seed: string, path: string, results: Record<string, string>) => ({
      at: 0, label: '', ms: 0, opts: { fuzzSeed: seed },
      result: { [`${path}:VaultTest`]: { test_results: Object.fromEntries(Object.entries(results).map(([k, status]) => [k, { status, kind: { Unit: { gas: 1 } } }])) } },
    })
    const found = outcomes([
      run('1', 'test/Vault.t.sol', { 'test_one()': 'Failure', 'test_two()': 'Success' }),
      run('2', 'test/Vault.t.sol', { 'test_one()': 'Success' }),
      run('3', 'test/Other.t.sol', { 'test_two()': 'Failure' }),
    ], 'test/Vault.t.sol')
    expect(outcomeOf(found, 'VaultTest', 'test_one')).toMatchObject({ status: 'Success', opts: { fuzzSeed: '2' } })
    expect(outcomeOf(found, 'VaultTest', 'test_two')).toMatchObject({ status: 'Success', opts: { fuzzSeed: '1' } })
    expect(outcomeOf(found, 'VaultTest', 'test_new')).toBeUndefined()
    const empty = outcomes([{ at: 0, label: '', ms: 0, opts: {}, result: { 'test/Vault.t.sol:VaultTest': { test_results: { 'invariant_solvent()': { status: 'Success', kind: { Invariant: { runs: 1, calls: 5, reverts: 5, metrics: {} } } } } } } }], 'test/Vault.t.sol')
    expect(outcomeOf(empty, 'VaultTest', 'invariant_solvent')).toMatchObject({ status: 'Success', nothing: 'Each of the 5 calls reverted, so nothing was tested.' })
    const broken = outcomes([run('4', 'test/Vault.t.sol', { 'setUp()': 'Failure' })], 'test/Vault.t.sol')
    expect(outcomeOf(broken, 'VaultTest', 'test_one')?.status).toBe('Failure')
  })
})
