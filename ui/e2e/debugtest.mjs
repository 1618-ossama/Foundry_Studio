// Forge tests in the debugger, without a node: where they open, and stepping by line and by opcode.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { assert, flat, step, until, withStudio } from './harness.mjs'

const SOURCE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Test} from "forge-std/Test.sol";
contract Count {
    uint256 public n;
    function inc(uint256 by) external {
        require(by < 10, "too big");
        n += by;
    }
}
contract Spinner {
    uint256 public turns;
    function spin(uint256 times, bool ok) external {
        uint256 s;
        for (uint256 i; i < times; i++) s += i;
        turns = times;
        require(ok || s == 1, "spun out");
    }
}
contract Relay {
    Spinner public s = new Spinner();
    function go(uint256 times) external { s.spin(times, false); }
}
contract KindsTest is Test {
    Count c;
    function setUp() public { c = new Count(); targetContract(address(c)); }
    function test_Assert() public {
        c.inc(3);
        vm.prank(address(7));
        c.inc(1);
        assertEq(c.n(), 5, "sum");
        c.inc(2);
    }
    function test_Revert() public { c.inc(3); c.inc(42); }
    function test_Panic() public view {
        uint256 z = c.n();
        z = z - 1;
    }
    function test_Pass() public { c.inc(3); assertEq(c.n(), 3); }
    function test_Fuzz(uint256 x) public { c.inc(x); }
    function test_Loop() public {
        uint256 s;
        for (uint256 i; i < 12000; i++) s += i;
        assertEq(s, 1);
    }
    function test_Deep() public {
        Relay r = new Relay();
        r.go(12000);
    }
    function invariant_Small() public view { assertLt(c.n(), 7); }
}
`
const lineOf = (text) => SOURCE.split('\n').findIndex((l) => l.includes(text)) + 1

async function setup({ page, open, project }) {
  const root = await project('starter')
  writeFileSync(`${root}/test/Kinds.t.sol`, SOURCE)
  const tests = await open('tests')
  const run = async (opts = {}) => {
    await page.evaluate(async (opts) => (await import('/src/panels/tests-state.ts')).run('Kinds', { matchContract: '^KindsTest$', invariantRuns: 20, invariantDepth: 20, ...opts }), opts)
    await tests.getByText('test_Assert()').first().waitFor()
  }
  const d = page.locator('[data-panel="debugger"]')
  /** Opens a test in the debugger and returns the header. */
  const debug = async (name, suite = 'test/Kinds.t.sol:KindsTest') => {
    await open('tests')
    await page.evaluate(async (n) => { const m = await import('/src/panels/tests-state.ts'); m.useTests.setState({ selected: n }) }, `${suite}::${name}`)
    await tests.locator('.tests-title', { hasText: name }).waitFor()
    await tests.getByRole('button', { name: 'Debug opcodes' }).click()
    // The longest trace is 290 MB, which takes a busy machine a while to read.
    await until(async () => (await d.locator('.dbg-summary').innerText()).includes(name) && !(await d.getByText('Tracing…').count()), `${name} in the debugger`, 90_000)
    return flat(d.locator('.dbg-summary'))
  }
  const source = async () => ({ head: await flat(d.locator('.dbg-source-head')), line: await flat(d.locator('.dbg-src .code-line.active').first()) })
  const at = (text) => until(async () => { const s = await source(); return s.head.includes(`Kinds.t.sol:${lineOf(text)}`) && s.line.includes(text) }, `the debugger to be at ${text}`)
  const phases = d.getByRole('combobox', { name: 'Call of this test' })
  const byOpcode = () => d.getByRole('tab', { name: 'Opcodes', exact: true }).click()
  return { root, tests, run, d, debug, at, phases, page, byOpcode }
}

async function kinds(studio) {
  const { page, inPage, shot, node } = studio
  const { root, run, d, debug, at, phases } = await setup(studio)
  await run()

  assert.match(await debug('test_Assert()'), /Reverted.*4 != 5/s)
  await at('assertEq(c.n(), 5, "sum");')
  await d.getByRole('tab', { name: /Call frames/ }).click()
  // inc(3), inc(1) and n(), inside the test.
  assert.match(await flat(d.locator('.dbg-frames')), /KindsTest\.test_Assert\(\).*Count\.inc\(3\).*Count\.inc\(1\).*Count\.n\(\).*Rolled back/s)
  assert.equal(await d.locator('.dbg-frames li').count(), 4)
  await shot('debug-test')
  assert.equal(await inPage(() => window.studio.get().node.running), false, 'no node was needed')
  step('a failed assertion opens at the assertion, not in forge-std')

  await phases.selectOption({ index: 0 })
  await until(async () => /Succeeded/.test(await flat(d.locator('.dbg-summary'))), 'setUp')
  assert.match(await flat(d.locator('.dbg-frames')), /setUp\(\).*CREATE/s)
  step('setUp can be stepped through too')

  assert.match(await debug('test_Revert()'), /Reverted.*too big/s)
  await at('require(by < 10, "too big");')
  await debug('test_Panic()')
  await at('z = z - 1;')
  assert.match(await debug('test_Pass()'), /Succeeded/)
  await at('function test_Pass()')
  assert.equal(await d.getByRole('button', { name: 'Go to failure' }).count(), 0)
  step('reverts in contracts, panics and passing tests')

  // Starting a node must not disturb a test on screen.
  await debug('test_Revert()')
  await d.getByRole('button', { name: 'Back out' }).click()
  await at('c.inc(3); c.inc(42);')
  const position = await d.locator('.dbg-scrub').innerText()
  await node()
  await page.waitForTimeout(400)
  assert.equal(await d.locator('.dbg-scrub').innerText(), position)
  await d.getByRole('button', { name: 'Go to failure' }).click()
  await at('require(by < 10, "too big");')

  const file = `${root}/test/Kinds.t.sol`
  writeFileSync(file, readFileSync(file, 'utf8').replace('c.inc(42)', 'c.inc(4)'))
  await d.getByRole('button', { name: 'Run again' }).last().click()
  await d.getByText('Compared with the previous run').waitFor()
  assert.match(await flat(d.locator('.dbg-delta')), /reverted \(too big\) → succeeded/)
  step('edit, run again, compare')

  await inPage(() => window.studio.closeProject())
  await d.getByText('Nothing to debug yet').waitFor()
  step('the trace goes with its project')
}

const GATE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Floor {
    uint256 public floor;
    constructor(uint256 f) {
        require(f > 0, "no floor");
        floor = f;
    }
}
contract Gate is Floor {
    uint256 public cap = 100;
    constructor(uint256 f) Floor(f) {
        require(f < cap, "floor too high");
    }
}
`
const GATE_TEST = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Test} from "forge-std/Test.sol";
import {Gate} from "../src/Gate.sol";
contract Own {
    constructor(uint256 x) {
        require(x < 3, "own limit");
    }
}
contract GateTest is Test {
    function test_High() public { new Gate(500); }
    function test_Zero() public { new Gate(0); }
    function test_Salt() public { new Gate{salt: bytes32(uint256(1))}(500); }
    function test_Own() public { new Own(7); }
    function test_Good() public { new Gate(5); }
}
`

/** Constructors: forge makes `new Gate()` in a test into a cheatcode call, `new Own()` stays a CREATE. */
async function constructors(studio) {
  const { shot } = studio
  const { root, tests, page, d, debug, byOpcode } = await setup(studio)
  writeFileSync(`${root}/src/Gate.sol`, GATE)
  writeFileSync(`${root}/test/Gate.t.sol`, GATE_TEST)
  await page.evaluate(async () => (await import('/src/panels/tests-state.ts')).run('Gate', { matchContract: '^GateTest$' }))
  await tests.getByText('test_High()').first().waitFor()
  const open = (name) => debug(name, 'test/Gate.t.sol:GateTest')
  const line = () => flat(d.locator('.dbg-src .code-line.active').first())
  const at = (file, text) => until(async () => (await flat(d.locator('.dbg-source-head'))).includes(file) && (await line()).includes(text), `the debugger to be at ${text}`)
  const frames = async () => { await d.getByRole('tab', { name: /Call frames/ }).click(); return flat(d.locator('.dbg-frames')) }

  assert.match(await open('test_High()'), /Reverted.*floor too high/s)
  await at('src/Gate.sol', 'require(f < cap, "floor too high");')
  assert.match(await frames(), /CREATE \| new Gate\(500\) \| Reverted: floor too high/)
  await shot('constructor-revert')
  step('a failing constructor opens at its require')

  await open('test_Zero()')
  await at('src/Gate.sol', 'require(f > 0, "no floor");')
  assert.match(await frames(), /new Gate\(0\)/)
  await open('test_Salt()')
  await at('src/Gate.sol', 'require(f < cap, "floor too high");')
  assert.match(await frames(), /CREATE2 \| new Gate\(500\)/)
  await open('test_Own()')
  await at('test/Gate.t.sol', 'require(x < 3, "own limit");')
  assert.match(await frames(), /CREATE \| new Own\(7\)/)
  step('in a base constructor, with a salt, and for a plain CREATE')

  assert.match(await open('test_Good()'), /Succeeded/)
  await byOpcode()
  await d.getByLabel('Jump to').selectOption('write')
  const next = d.getByRole('button', { name: 'Next match' })
  for (const want of ['uint256 public cap = 100;', 'floor = f;']) {
    for (let n = 0; n < 6 && !(await line()).includes(want); n++) await next.click()
    await at('src/Gate.sol', want)
  }
  await d.getByRole('tab', { name: /^Storage/ }).click()
  await until(async () => /Account Gate.*cap.*100.*written/s.test(await flat(d.locator('.dbg-pane').nth(1))), 'the account being constructed')
  assert.match(await frames(), /CREATE \| new Gate\S*.*\(5\)/)
  await shot('constructor-steps')
  step('initialised state variables and base constructors have their lines')
}

async function campaigns(studio) {
  const { run, d, debug, at, phases } = await setup(studio)
  await run()
  await debug('test_Fuzz(uint256)')
  await at('require(by < 10, "too big");')
  await d.getByRole('tab', { name: /Call frames/ }).click()
  const input = /Count\.inc\((\d+)\)/.exec(await flat(d.locator('.dbg-frames')))
  assert.ok(BigInt(input[1]) >= 10n, 'the counterexample is what runs')
  step('a fuzz counterexample')

  await debug('invariant_Small()')
  await at('assertLt(c.n(), 7)')
  const names = await phases.locator('option').allInnerTexts()
  assert.match(names[0], /^1\. KindsTest\.setUp\(\)$/)
  assert.match(names.at(-1), /KindsTest\.invariant_Small\(\), reverted$/)
  // The calls between them add up to what broke it.
  const calls = names.slice(1, -1)
  assert.ok(calls.length && calls.every((p) => /Count\.inc\(\d+\)/.test(p)), names.join())
  const sum = calls.filter((p) => !/reverted/.test(p)).reduce((n, p) => n + Number(/inc\((\d+)\)/.exec(p)[1]), 0)
  assert.ok(sum >= 7, names.join())
  step('an invariant with the sequence that broke it')

  assert.match(await debug('test_Loop()'), /only the end is shown; [\d,]+ steps are left out/)
  await at('assertEq(s, 1);')
  step('a test too long to show keeps its end')
}

/** Traces too long to show whole that fail deep inside a call. */
async function long(studio) {
  const { page, app, shot, node } = studio
  const { run, d, debug, at, byOpcode } = await setup(studio)
  const summary = () => flat(d.locator('.dbg-summary'))
  const position = async () => Number(/^([\d,]+) \//.exec(await d.locator('.dbg-scrub').innerText())[1].replaceAll(',', ''))
  await run({ matchTest: 'test_(Assert|Deep)' })

  assert.match(await debug('test_Deep()'), /spun out.*only the end and the calls that led to it are shown; [\d,]+ steps are left out/s)
  await at('require(ok || s == 1, "spun out");')
  await shot('debug-long-test')
  await d.getByRole('tab', { name: /Call frames/ }).click()
  const frames = await flat(d.locator('.dbg-frames'))
  assert.match(frames, /KindsTest\.test_Deep\(\).*CALL.*Relay.*CALL.*Spinner.*Reverted/s)
  assert.equal(await d.locator('.dbg-frames li').count(), 3, 'the constructors returned in the left-out part')
  await byOpcode()
  // The first call of the end is the innermost one; before it are the calls that led to it.
  await d.locator('.dbg-frames li button').nth(2).click()
  const first = await position()
  assert.match(await flat(d.locator('.dbg-explain')), /^[\d,]+ steps before this one are left out\./)
  assert.equal(await d.locator('.dbg-item.changed').count(), 0, 'nothing is new next to a step that is not there')
  await at('for (uint256 i; i < times; i++)')
  await shot('debug-long-gap')
  await d.getByRole('button', { name: 'Step back' }).click()
  assert.equal(await position(), first - 1)
  assert.match(await flat(d.locator('.dbg-explain')), /CALL calls Spinner.*forwarding [\d,]+ gas/)
  await at('s.spin(times, false);')
  await d.getByRole('button', { name: 'Step over' }).click()
  assert.ok((await position()) > first, 'stepping over the call crosses the gap')
  await d.getByRole('tab', { name: /Storage/ }).click()
  await d.getByText('Slots used only in the left-out steps are not listed.').waitFor()
  step('a failure inside a long external call stays on screen')

  await node()
  const hashes = await app(async (c, s) => {
    const spinner = await c.deploy(s.get().contracts.find((x) => x.name === 'Spinner'))
    const send = async (ok) => (await c.write(spinner, 'spin', [12000n, ok], s.get().accounts[0], { force: true })).transactionHash
    return { failed: await send(false), passed: await send(true) }
  })
  const trace = async (hash, expected) => {
    await page.evaluate((hash) => window.studio.debug({ kind: 'tx', hash }), hash)
    await until(async () => (await summary()).includes(hash.slice(0, 10)) && !(await d.getByText('Tracing…').count()), 'the transaction', 90_000)
    assert.match(await summary(), expected)
  }
  await trace(hashes.failed, /Reverted.*spun out.*only the end is shown; [\d,]+ steps are left out/s)
  await at('require(ok || s == 1, "spun out");')
  assert.match(await flat(d.locator('.dbg-explain')), /REVERT undoes/)
  assert.equal(await d.getByRole('button', { name: /Show the/ }).count(), 0)
  await shot('debug-long-tx')
  step('a failed long transaction shows its end')

  // Its replay has to show the same part, or the two could not be compared.
  await d.getByRole('button', { name: 'Compare', exact: true }).click()
  const c = page.locator('[data-panel="compare"]')
  await c.getByRole('button', { name: 'Run as B' }).click()
  await c.locator('.cmp-summary').waitFor({ timeout: 90_000 })
  assert.match(await flat(c.locator('.cmp-summary')), /Both reverted.*\(no change\).*Both run the same instructions/s)
  assert.equal(await c.getByText(/Only the end is shown: [\d,]+ steps are left out/).count(), 2)
  assert.equal(await c.getByText('cannot repeat the original').count(), 0)
  await shot('debug-long-compare')
  step('its replay shows the same end')

  await trace(hashes.passed, /Succeeded.*only the first [\d,]+ steps are shown/s)
  await d.getByRole('button', { name: 'Show the end' }).click()
  await until(async () => /only the end is shown/.test(await summary()), 'the end', 90_000)
  await d.getByRole('button', { name: 'Show the start' }).click()
  await until(async () => /only the first/.test(await summary()), 'the start', 90_000)
  step('a successful one offers its end')

  // Millions of steps: the node is not asked to write all of them down.
  const endless = await app(async (c, s) => {
    const spinner = s.get().contracts.find((x) => x.name === 'Spinner')
    const { address } = await c.deploy(spinner)
    const hash = await c.rpc('eth_sendTransaction', { from: s.get().accounts[0], to: address, data: c.encode(spinner, 'spin', [10n ** 9n, false]), gas: '0x1312d00' })
    await c.receiptOf(hash)
    return hash
  })
  const began = Date.now()
  await trace(endless, /Reverted.*only the first [\d,]+ steps are shown[ |]*; the end could not be read/s)
  assert.ok(Date.now() - began < 30_000, `${Date.now() - began} ms`)
  assert.match(await d.getByText('; the end could not be read').getAttribute('title'), /gigabytes of memory/)
  step('a run of millions of steps shows its start and says why not its end')
}

async function settings(studio) {
  const { inPage } = studio
  const { run, debug, at } = await setup(studio)
  const code = () => inPage(() => window.studio.get().contracts.find((c) => c.name === 'Vault').deployedBytecode)
  const before = await code()
  await run({ optimizerRuns: 1, matchTest: 'test_(Assert|Revert)' })
  await debug('test_Assert()')
  await at('assertEq(c.n(), 5, "sum");')
  await debug('test_Revert()')
  await at('require(by < 10, "too big");')
  assert.equal(await code(), before, "another optimizer setting is not the project's build")
  step('source lines are right under other compiler settings')
}

const MATHS = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
library Maths {
    function half(uint256 a) internal pure returns (uint256) {
        uint256 r = a / 2;
        return r;
    }
}
`
const SHOP = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Maths} from "../lib/maths/Maths.sol";
abstract contract Owned {
    address public owner;
    constructor() {
        owner = msg.sender;
    }
    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }
    function rename(address next) public virtual onlyOwner {
        owner = next;
    }
}
contract Shop is Owned {
    uint256 public total = 7;
    constructor(uint256 start) {
        total += start;
    }
    function buy(uint256 amount) external onlyOwner returns (uint256) {
        uint256 fee = _fee(amount);
        // Not a line that runs.
        total += amount - fee;
        return total;
    }
    function _fee(uint256 amount) internal pure returns (uint256) {
        uint256 h = Maths.half(amount);
        return h / 10;
    }
    function rename(address next) public override {
        super.rename(next);
    }
    function sum(uint256 n) external pure returns (uint256 s) {
        for (uint256 i; i < n; i++) {
            s += i;
        }
    }
    function raw(uint256 a) external pure returns (uint256 r) {
        assembly {
            r := add(a, 1)
            r := mul(r, 2)
        }
    }
    function fact(uint256 n) public pure returns (uint256) {
        if (n < 2) return 1;
        return n * fact(n - 1);
    }
    function never() external {
        total = 0;
    }
}
contract Proxy {
    address immutable to;
    constructor(address target) {
        to = target;
    }
    fallback() external payable {
        (bool ok, bytes memory out) = to.delegatecall(msg.data);
        require(ok);
        assembly { return(add(out, 32), mload(out)) }
    }
}
`
const SHOP_TEST = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Test} from "forge-std/Test.sol";
import {Shop, Proxy} from "../src/Shop.sol";
contract ShopTest is Test {
    function test_All() public {
        Shop shop = new Shop(1);
        uint256 t = shop.buy(100);
        shop.rename(address(5));
        shop.sum(2);
        shop.raw(4);
        Shop p = Shop(address(new Proxy(address(shop))));
        p.fact(2);
        assertEq(t, 103);
    }
    function test_Long() public {
        Shop shop = new Shop(1);
        shop.sum(5000);
    }
}
`
/** The lines of test_All in the order they run, by a piece of each. */
const LINES = `new Shop(1) | total = 7 | owner = msg.sender | total += start
  shop.buy(100) | require(msg.sender == owner | uint256 fee | uint256 h | return h / 10 | total += amount | return total
  shop.rename(address(5)) | super.rename | require(msg.sender == owner | owner = next
  shop.sum(2) | for (uint256 i | s += i | for (uint256 i | s += i | for (uint256 i
  shop.raw(4) | add(a, 1) | mul(r, 2)
  new Proxy | to = target
  p.fact(2) | to.delegatecall | if (n < 2) | return n * fact | if (n < 2) | require(ok) | return(add(out
  assertEq(t, 103)`.split(/[|\n]/).map((l) => l.trim())

/** What is left of them when the IR is optimized: other statements are merged with these. */
const IR_LINES = `new Shop(1) | owner = msg.sender | shop.buy(100) | require(msg.sender == owner | total += amount | shop.rename(address(5))
  shop.sum(2) | for (uint256 i | s += i | for (uint256 i | s += i | for (uint256 i | shop.raw(4) | to = target
  p.fact(2) | to.delegatecall | if (n < 2) | return n * fact | if (n < 2) | require(ok) | assertEq(t, 103)`.split(/[|\n]/).map((l) => l.trim())

/** A project whose test goes through modifiers, inherited functions, a library, assembly, a loop and a proxy. */
async function shopProject(studio) {
  const { inPage, page, project } = studio
  const root = await project('starter')
  mkdirSync(`${root}/lib/maths`)
  writeFileSync(`${root}/lib/maths/Maths.sol`, MATHS)
  writeFileSync(`${root}/src/Shop.sol`, SHOP)
  writeFileSync(`${root}/test/Shop.t.sol`, SHOP_TEST)
  const d = page.locator('[data-panel="debugger"]')
  let runs = 0
  const debug = async (test, opts = {}) => {
    const name = `${test}, run ${++runs}`
    await inPage((t) => window.studio.debug(t), { kind: 'test', name, labels: {}, opts: { matchTest: `^${test}\\(`, matchContract: '^ShopTest$', matchPath: 'test/Shop.t.sol', ...opts } })
    await until(async () => (await d.locator('.dbg-summary').innerText()).includes(name) && !(await d.getByText('Tracing…').count()), name, 90_000)
  }
  /** File, line and text on screen. */
  const now = () => inPage(() => {
    const p = document.querySelector('[data-panel="debugger"]'), of = (s) => p.querySelector(s)?.innerText ?? ''
    return { file: /(\w+)(\.t)?\.sol:\d+/.exec(of('.dbg-source-head'))?.[0] ?? '', text: of('.code-line.active .code-text').trim(), step: of('.dbg-scrub') }
  })
  const at = (text) => until(async () => (await now()).text.includes(text), `the debugger to be at ${text}`)
  const press = async (keys, ...texts) => { await page.keyboard.press(keys); for (const t of texts) await at(t) }
  const number = (text) => d.locator('.code-line', { hasText: text }).first().locator('.code-no')
  return { root, d, debug, now, at, press, number }
}

async function byLine(studio) {
  const { page, shot, open } = studio
  const { d, debug, now, at, press } = await shopProject(studio)
  // The compiler moves, shares and inlines code, but the lines are the same.
  for (const [how, opts] of [['the optimizer', {}], ['the optimizer for size', { optimizerRuns: 1 }], ['the IR', { viaIr: true }]]) {
    await debug('test_All', opts)
    await at('new Shop(1)')
    const seen = []
    for (let last = ''; seen.length < LINES.length + 12; ) {
      const { text, step } = await now()
      if (step === last) break
      last = step
      // Compiled via the IR, a modifier's `_` has code of its own.
      if (text !== '_;') seen.push(text)
      await page.keyboard.press('F11')
    }
    // After the last line comes the end of the run, which has none of its own.
    assert.match(seen.pop(), /^assertEq\(t, 103\)/)
    await d.locator('.dbg-stale').waitFor()
    if (opts.viaIr) {
      let n = 0
      for (const t of seen) if (IR_LINES[n] && t.includes(IR_LINES[n])) n++
      assert.equal(IR_LINES[n], undefined, seen.join('\n'))
      assert.ok(seen.length <= LINES.length, seen.join('\n'))
    } else assert.deepEqual(seen.map((t, i) => (t.includes(LINES[i]) ? LINES[i] : t)), LINES, `with ${how}`)
    step(`the lines in order, compiled with ${how}`)
  }

  await debug('test_All')
  await at('new Shop(1)')
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains('dbg')), true, 'the keys work without a click')
  await press('F10', 'shop.buy(100)')
  await press('F11', 'require(msg.sender == owner')
  await press('F10', 'uint256 fee')
  await press('F11', 'uint256 h')
  await shot('debug-lines')
  await press('Shift+F11', 'uint256 fee')
  await press('ArrowRight', 'total += amount')
  await press('ArrowLeft', 'uint256 fee')
  await press('Control+F11', 'require(msg.sender == owner')
  await press('Control+Shift+F11', 'shop.buy(100)')
  await press('Control+F10', 'new Shop(1)')
  await press('End')
  await press('Control+F10', 'assertEq(t, 103)')
  await press('Control+F11', 'return(add(out')
  const button = (name) => d.getByRole('button', { name, exact: true })
  await button('Back out').click(); await at('p.fact(2)')
  await button('Next line').click(); await at('assertEq(t, 103)')
  await button('Previous line').click(); await at('p.fact(2)')
  await button('Into').click(); await at('to.delegatecall')
  await button('Out').click(); await at('p.fact(2)')
  step('over, into and out, forwards and back, by key and by button')

  // Someone who is writing keeps the focus.
  const opening = debug('test_All')
  await page.keyboard.press('Control+k')
  await page.keyboard.type('storage')
  await opening
  await at('new Shop(1)')
  assert.equal(await page.locator('.palette input').inputValue(), 'storage')
  assert.equal(await page.evaluate(() => document.activeElement.closest('.palette') !== null), true)
  await page.keyboard.press('Escape')
  step('opening takes the focus, but not from someone who is writing')

  await open('debugger') // in its own workspace, where it has the whole width
  await page.setViewportSize({ width: 768, height: 900 })
  const bar = await until(() => d.locator('.toolbar').evaluate((t) => t.clientWidth <= 700 && { over: t.scrollWidth - t.clientWidth, height: t.clientHeight }), 'a narrow panel')
  assert.ok(bar.over <= 0 && bar.height <= 80, JSON.stringify(bar))
  const boxes = await Promise.all([d.locator('.code-line.active').first().boundingBox(), d.boundingBox()])
  assert.ok(boxes[0].y + boxes[0].height < boxes[1].y + boxes[1].height, 'the line is on screen without scrolling')
  await shot('debug-lines-narrow')
  step('the controls fit in 700 pixels, with the line in view')
}

async function breakpoints(studio) {
  const { page, shot, inPage } = studio
  const { d, debug, now, at, press, number } = await shopProject(studio)
  const toast = (text) => page.getByText(text).first().waitFor()
  await debug('test_All')
  await at('new Shop(1)')
  await press('F10', 'shop.buy(100)')
  await press('F11', 'require(msg.sender == owner')

  // On a comment, it takes the next line with code.
  await number('// Not a line that runs.').click()
  await d.locator('.code-line.break', { hasText: 'total += amount' }).waitFor()
  await number('return n * fact').click()
  await number('total = 0;').click()
  await d.locator('.code-line.break.idle', { hasText: 'total = 0;' }).waitFor()
  assert.equal(await d.locator('.code-line.break').count(), 3)
  await shot('debug-breakpoints')
  await press('F8', 'total += amount')
  await press('F8', 'return n * fact')
  await press('F8')
  await toast('No breakpoint ahead: this is the end of the run.')
  await press('Control+F8', 'return n * fact')
  await d.getByRole('button', { name: 'Continue back' }).click(); await at('total += amount')
  step('breakpoints, also on a line without code and one that never runs')

  await number('return h / 10').click({ modifiers: ['Control'] }); await at('return h / 10')
  await number('mul(r, 2)').click({ modifiers: ['Control'] }); await at('mul(r, 2)')
  assert.equal(await d.locator('.code-line.break').count(), 3, 'running to a line sets no breakpoint')
  await number('total = 0;').click({ modifiers: ['Control'] })
  await toast(/This run does not get to line \d+\./)
  await at('mul(r, 2)')
  step('run to a line, ahead or behind')

  await debug('test_All')
  await at('new Shop(1)')
  await press('F8', 'total += amount')
  await number('total += amount').click()
  await until(async () => (await d.locator('.code-line.break').count()) === 2, 'one breakpoint less')
  await d.getByRole('button', { name: 'Remove 2 breakpoints' }).click()
  await until(async () => !(await d.locator('.code-line.break').count()), 'no breakpoints')
  step('they are there in the next run, until they are removed')

  // Libraries are passed over, unless asked for.
  await number('uint256 h').click({ modifiers: ['Control'] }); await at('uint256 h')
  await press('F11', 'return h / 10')
  await press('Control+F10', 'uint256 h')
  await d.getByLabel('Libraries too').check()
  await press('F11', 'uint256 r = a / 2')
  assert.match((await now()).file, /^Maths\.sol:5$/)
  await d.getByLabel('Libraries too').uncheck()
  step('code in lib/ is entered only if asked')

  // By opcode, something of the source is always there.
  await d.getByRole('tab', { name: 'Opcodes', exact: true }).click()
  const slider = d.locator('.dbg-scrub input'), last = Number(await slider.getAttribute('max'))
  let stale = 0
  for (let n = 0; n <= last; n += 17) {
    await slider.fill(String(n))
    const seen = await inPage(() => { const p = document.querySelector('[data-panel="debugger"]'); return { stale: !!p.querySelector('.dbg-stale'), lines: p.querySelectorAll('.dbg-src .code-line.active').length, frame: p.querySelector('.dbg-src').innerText.slice(0, 80) } })
    if (seen.stale && !stale++) await shot('debug-stale')
    assert.ok(seen.lines > 0, `step ${n + 1}: ${seen.frame}`)
  }
  assert.ok(stale > 3, 'some instructions are the compiler’s own')
  step('the last line stays while the compiler’s own code runs')

  await d.getByRole('tab', { name: 'Lines', exact: true }).click()
  await debug('test_Long', { optimizerRuns: 1 })
  await at('new Shop(1)')
  const steps = Number((await now()).step.split('/')[1].replace(/\D/g, ''))
  assert.ok(steps > 100_000, `${steps} steps`)
  const took = await inPage(async () => {
    const box = document.querySelector('.dbg'), frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r)))
    const press = async (key, ctrlKey) => { box.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true })); await frame() }
    const began = performance.now()
    for (let n = 0; n < 30; n++) await press('F11')
    await press('F8')
    await press('F10', true)
    return performance.now() - began
  })
  await at('shop.sum(5000)')
  console.log(`     ${steps} steps: ${Math.round(took / 32)} ms for each line`)
  assert.ok(took < 32 * 150, `${took} ms`)
  step('a trace of more than a hundred thousand steps goes line by line without delay')
}

/** The run of a failed test is recorded while somebody reads what went wrong, and only used if it still holds. */
async function ready(studio) {
  const { page, inPage, open, shot } = studio
  const asked = []
  page.on('request', (r) => {
    const b = r.url().endsWith('/rpc') ? r.postDataJSON() : {}
    if (b.method === 'forge.debug') asked.push({ early: !!b.params.early, test: b.params.matchTest, over: r.response() })
  })
  const { root, tests, run, d, at } = await setup(studio)
  const debug = async () => { await open('tests'); await tests.getByRole('button', { name: 'Debug opcodes' }).click() }
  /** Debug runs that the list of programs shows. */
  const runs = () => inPage(() => window.studio.get().jobs.filter((j) => j.args.includes('--dump')).length)
  await run({ matchTest: 'test_(Assert|Revert|Pass)' })
  await until(() => asked.length === 1, 'the failed test on screen to be recorded')
  assert.deepEqual([asked[0].early, asked[0].test], [true, '^test_Assert\\(\\)$'])
  await asked[0].over
  await until(async () => (await runs()) === 0, 'it to be gone from the list of programs')
  await debug()
  await at('assertEq(c.n(), 5, "sum");')
  assert.equal(await runs(), 0, 'nothing had to run again')
  await shot('debug-ready')
  step('the debugger opens with what was recorded while the failure was on screen')

  // By another program, of which the app has not heard.
  const file = `${root}/test/Kinds.t.sol`
  writeFileSync(file, SOURCE.replace('assertEq(c.n(), 5, "sum");', 'assertEq(c.n(), 4, "sum");'))
  await debug()
  await until(async () => /Succeeded/.test(await flat(d.locator('.dbg-summary'))), 'the test as it is now', 30_000)
  assert.equal(await runs(), 1)
  step('after a change it runs again, and shows what it does now')

  // What was built before is the same object, so nothing that shows it is drawn anew.
  const pass = () => inPage(async () => (await import('/src/panels/tests-state.ts')).run('Kinds', { matchContract: '^KindsTest$', matchTest: 'test_Pass' }))
  await pass()
  await inPage(() => (window.before = window.studio.get().contracts))
  const now = asked.length
  await pass()
  assert.ok(await inPage(() => window.before.length > 5 && window.before === window.studio.get().contracts))
  await page.waitForTimeout(600)
  assert.equal(asked.length, now, 'a test that passes is not recorded')
  step('a run that compiles nothing changes nothing')
}

await Promise.all([withStudio(ready), withStudio(byLine), withStudio(breakpoints), withStudio(kinds), withStudio(campaigns), withStudio(long), withStudio(settings), withStudio(constructors)])
