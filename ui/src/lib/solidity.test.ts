import { describe, expect, it } from 'vitest'
import { declared, mustReach, outline, places, units } from './solidity'

const VAULT = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {X} from "./contract Fake { function no() public {} }.sol";

/* contract Commented {} */
abstract contract Base { function hook(uint256) internal virtual; }

contract Vault is Base {
    uint256 public total; // function notThis() public {}
    modifier onlyOwner { require(msg.sender == owner, "{"); _; }
    constructor(address a) { owner = a; }
    receive() external payable {}

    function deposit(uint256 amount, Key memory key, mapping(address => uint256) storage m)
        external
        onlyOwner
        returns (uint256 kept)
    {
        kept = uint128(amount);
        total += uint128(amount);
    }

    function withdraw(uint256 amount) external {
        require(amount > 0, "nothing // here");
        total -= uint128(amount);
        if (amount > 5) {
            total -= 1;
        } else {
            total -= uint128(amount);
        }
    }
}
function free(address) pure returns (bool) { return true; }
`
const line = (text: string, part: string, n = 0) => text.split('\n').flatMap((l, k) => (l.includes(part) ? [k + 1] : []))[n]

describe('the outline of a file', () => {
  it('finds contracts and functions, not what is in comments and strings', () => {
    expect(outline(VAULT).map((c) => [c.kind, c.name, c.abstract, c.line, c.endLine, c.blocks.map((f) => f.name)])).toEqual([
      ['contract', 'Base', true, 6, 6, ['hook(uint256)']],
      ['contract', 'Vault', false, 8, 32, ['onlyOwner', 'constructor', 'receive', 'deposit(uint256,Key,mapping(address=>uint256))', 'withdraw(uint256)']],
      ['function', 'free(address)', false, 33, 33, []],
    ])
    const [, { blocks }] = outline(VAULT)
    expect(blocks.map((f) => [f.line, f.endLine, f.body !== undefined])).toEqual([[10, 10, true], [11, 11, true], [12, 12, true], [14, 21, true], [23, 31, true]])
    expect(outline(VAULT)[0].blocks[0].body).toBeUndefined()
  })
  it('copes with what is being typed', () => {
    for (const text of ['', 'contract', 'contract A', 'contract A {', 'contract A { function', 'contract A { function f(', 'contract A { function f(uint', 'contract A { function f() public', '/* contract A {', '"', 'function f()']) expect(() => outline(text), text).not.toThrow()
    expect(outline('contract A { function f(uint256 x) public {')[0].blocks.map((f) => f.name)).toEqual(['f(uint256)'])
  })
  it('knows the last statement, if a call cannot succeed without it', () => {
    const last = (body: string) => { const text = `contract A { function f() public {${body}} }`; return mustReach(text, outline(text)[0].blocks[0]) }
    expect(last('\n require(x);\n total += 1;\n')).toBe(3)
    expect(last('\n a();\n if (x) {\n  b();\n } else {\n  c();\n }\n')).toBe(3)
    expect(last('\n for (uint i; i < 3; i++) {\n  b();\n }\n')).toBe(2)
    expect(last('\n try x.f() {\n  a();\n } catch {\n  b();\n }\n')).toBe(2)
    expect(last(' require(x); total += 1; ')).toBe(1)
    expect(last('\n a(); // return\n if (x) {\n  return;\n }\n')).toBe(3)
    expect(last('\n returned = 1;\n return 5;\n')).toBe(3)
    expect(last('')).toBeUndefined()
    // It can end before, or there is nothing but failure at its end.
    for (const body of ['if (x) return;\n b();\n', 'assembly { return(0, 32) }\n b();\n', 'if (x) { n = 1; }\n revert Zero();\n', 'a();\n require( false, "no");\n']) expect(last(`\n ${body}`)).toBeUndefined()
    expect(mustReach('interface I { function f() external; }', outline('interface I { function f() external; }')[0].blocks[0])).toBeUndefined()
  })
})

describe('the pieces of a file', () => {
  it('hold everything once', () => {
    const all = units(VAULT)
    expect(all.map((u) => [u.id, u.kind, u.line])).toEqual([['', 'rest', 1], ['Base', 'rest', 6], ['Vault', 'rest', 8], ['Vault.onlyOwner', 'modifier', 10], ['Vault.constructor', 'function', 11], ['Vault.receive', 'function', 12],
      ['Vault.deposit(uint256,Key,mapping(address=>uint256))', 'function', 14], ['Vault.withdraw(uint256)', 'function', 23], ['free(address)', 'function', 33]])
    const code = (s: string) => s.replace(/\s+/g, '')
    expect(all.reduce((n, u) => n + code(u.text).length, 0)).toBe(code(VAULT).length)
    // A function without a body belongs to what its contract declares.
    expect(all[1].text).toContain('function hook')
    expect(all[2].text).toMatch(/uint256 public total;/)
    expect(all[2].text).not.toMatch(/withdraw/)
  })
  it('tell code from comments and spaces', () => {
    const of = (text: string) => Object.fromEntries(units(text).map((u) => [u.id, u.of])), was = of(VAULT)
    const now = of(VAULT.replace('kept = uint128(amount);', 'kept = uint128( amount ); // as before').replace('total -= 1;', 'total -= 2;'))
    expect(Object.keys(was).filter((k) => was[k] !== now[k])).toEqual(['Vault.withdraw(uint256)'])
    // The same mark as an anchor has, so that one can be held against the other.
    expect(places(VAULT).anchor(line(VAULT, 'total -= 1;'))!.of).toBe(was['Vault.withdraw(uint256)'])
    expect(units('interface I { function a() external; function b() external; }').map((u) => u.id)).toEqual(['I'])
    for (const text of ['', 'contract', 'contract A {', 'contract A { function f() public {']) expect(() => units(text), text).not.toThrow()
  })
})

describe('what a contract declares', () => {
  it('has its bases and its own state, whatever else is in it', () => {
    const text = `import {Base as Mine, Other} from "./Base.sol";
      contract A is Mine, lib.Owned(msg.sender), Other ( 1 , f(2, 3) ) {
        using Lib for uint256; type Price is uint128; error Bad(uint256 a); event Did(address indexed who, uint256 what);
        struct Point { uint256 x; mapping(uint => bool) seen; } enum Kind { One, Two }
        uint256 public total = 1 + 2; /* uint256 commented; */ Point internal p = Point({x: 1}); string constant NAME = "a; uint256 quoted;";
        mapping(address owner => mapping(uint256 => Kind)) public   byOwner;
        function(uint256) external returns (bool) internal hook; uint256[2][] list; A immutable self; bytes32 private transient lock;
        constructor() { uint256 local = 1; total = local; }
        modifier only { _; }
        function f(uint256 x) public returns (uint256 y) { uint256 z; y = x + z; }
        function g() external virtual;
        address last;
      }
      interface I { function h() external; } library L { uint256 constant ONE = 1; }
      abstract contract B layout at 0x10 is A { uint256 mine; }
      contract C is A layout at 0x20 {}`
    expect(declared(text)).toEqual([
      { name: 'A', bases: ['Base', 'Owned', 'Other'], state: ['total', 'p', 'NAME', 'byOwner', 'hook', 'list', 'self', 'lock', 'last'] },
      { name: 'B', bases: ['A'], state: ['mine'] },
      { name: 'C', bases: ['A'], state: [] },
    ])
  })
  it('copes with what is being typed', () => {
    for (const text of ['contract A is', 'contract A is B {', 'contract A { uint256', 'contract A { uint256 a', 'contract A { uint256 a; struct {', 'contract A { = ; } }', '{{{']) expect(() => declared(text), text).not.toThrow()
    expect(declared('contract A { uint256 a; function f() public { uint b;')).toEqual([{ name: 'A', bases: [], state: ['a'] }])
  })
})

describe('places that are found again', () => {
  const before = places(VAULT)
  const cast = before.anchor(line(VAULT, 'total -= uint128(amount)'))!
  it('names a place by its function and its line', () => {
    expect(cast).toMatchObject({ in: 'Vault.withdraw(uint256)', code: 'total-=uint128(amount);', nth: 0, at: 0 })
    expect(before.anchor(line(VAULT, 'total -= uint128(amount)', 1))).toMatchObject({ nth: 1, of: cast.of })
    expect(before.anchor(line(VAULT, 'kept = uint128'), 16)).toMatchObject({ in: 'Vault.deposit(uint256,Key,mapping(address=>uint256))', at: 5 })
    expect(before.anchor(line(VAULT, 'uint256 public total'))).toMatchObject({ in: 'Vault', code: 'uint256publictotal;' })
    expect(before.anchor(2)).toMatchObject({ in: '', code: 'pragmasolidity^0.8.20;' })
    expect(before.anchor(999)).toBeUndefined()
  })
  it('follows it when lines are added, comments change or the function moves', () => {
    const moved = `\n\n${VAULT.replace('total -= uint128(amount);', 'total   -= uint128( amount ); // why')}`
    expect(places(moved).find(cast)).toEqual({ line: line(VAULT, 'total -= uint128(amount)') + 2, same: true })
    const last = { ...cast, nth: 1 }
    expect(places(moved).find(last)).toEqual({ line: line(VAULT, 'total -= uint128(amount)', 1) + 2, same: true })
  })
  it('says when the function has changed, also elsewhere than in that line', () => {
    const unchecked = VAULT.replace('        require(amount > 0, "nothing // here");\n', '')
    expect(places(unchecked).find(cast)).toEqual({ line: line(unchecked, 'total -= uint128(amount)'), same: false })
    // One of two alike lines went: which of them is left cannot be told from the line.
    const fewer = VAULT.replace('        total -= uint128(amount);\n        if', '        if')
    expect(places(fewer).find({ ...cast, nth: 1 })).toEqual({ line: line(fewer, 'total -= uint128(amount)'), same: false })
  })
  it('does not take another place for it', () => {
    expect(places(VAULT.replaceAll('total -= uint128(amount)', 'total -= amount')).find(cast)).toBeUndefined()
    expect(places(VAULT.replace('function withdraw(', 'function take(')).find(cast)).toBeUndefined()
    // The same line in another function is another place.
    expect(places('contract Vault { function other() public {\ntotal -= uint128(amount);\n} }').find(cast)).toBeUndefined()
  })
  it('takes what is said about the first line of a contract for the whole of it', () => {
    const of = before.anchor(line(VAULT, 'contract Vault'))!
    expect(places(VAULT.replace('total -= 1;', 'total -= 2;')).find(of)).toMatchObject({ same: false })
    expect(places(VAULT.replace('pure returns', 'pure  returns')).find(of)).toMatchObject({ same: true })
  })
})

it('takes no longer than the text is long, whatever is in it', () => {
  const n = 100_000, started = performance.now()
  for (const text of ['\\"'.repeat(n), `${'\\"'.repeat(n)}\\`, 'function f( '.repeat(n), '{'.repeat(n) + '}'.repeat(n), 'function f() external { a; }\n'.repeat(n / 5), "'".repeat(n), '/*'.repeat(n)]) {
    const contract = `contract A {\n${text}\n}`
    declared(contract)
    units(contract)
    places(contract).anchor(2)
  }
  // What grows with the square of the length takes minutes.
  expect(performance.now() - started).toBeLessThan(15_000)
}, 60_000)
it('takes a string without an end to the end of its line', () => {
  const text = 'contract A {\n  string a = "}{;\n  uint256 b;\n  function f() external { c = \'}\\\n; }\n  uint256 d;\n}'
  expect(declared(text)[0].state).toEqual(['a', 'd'])
  expect(outline(text)[0]).toMatchObject({ line: 1, endLine: 7, blocks: [{ name: 'f()', line: 4, endLine: 5 }] })
})
