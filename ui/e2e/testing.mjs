// Test runner, gas and coverage. The regression tests the app writes must reproduce the failures.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { assert, becomes, flat, step, until, withStudio } from './harness.mjs'

const BROKEN = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test, console} from "forge-std/Test.sol";

contract Counter {
    uint256 public n;

    function add(uint256 by) external {
        n += by % 100;
    }
}

contract BrokenTest is Test {
    Counter counter;

    function setUp() public {
        counter = new Counter();
        targetContract(address(counter));
    }

    function test_Fails() public {
        console.log("about to fail");
        counter.add(3);
        assertEq(counter.n(), 4, "off by one");
    }

    function testFuzz_Fails(uint256 x) public pure {
        assertLt(x, 1e30);
    }

    function invariant_Small() public view {
        assertLt(counter.n(), 50);
    }
}
`
// Nobody opens it, so \`put\` and \`take\` always revert.
const SHUT = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";

contract Shut {
    bool open;
    uint256 public n;

    function put(uint256 x) public {
        require(open, "closed");
        n = x;
    }
}

contract Half is Shut {
    function small(uint8 x) external {
        n = x % 4;
    }
}

contract HollowTest is Test {
    Shut s;

    function setUp() public {
        s = new Shut();
        targetContract(address(s));
    }

    function invariant_Small() public view {
        assertLt(s.n(), 5);
    }
}

contract HalfTest is Test {
    Half h;

    function setUp() public {
        h = new Half();
        targetContract(address(h));
    }

    function invariant_Small() public view {
        assertLt(h.n(), 5);
    }
}
`
const picking = (panel) => (name) => panel.locator('.tests-row', { hasText: name }).first().click()

async function tests({ page, rpc, open, project, inPage, node, shot }) {
  const panel = await open('tests')
  await panel.getByText('No project open').waitFor()
  const root = await project('starter')
  await node()
  writeFileSync(`${root}/test/Broken.t.sol`, BROKEN)
  const idle = async () => { await page.waitForTimeout(200); await panel.locator('.tests-running').waitFor({ state: 'detached', timeout: 60_000 }) }
  const run = async () => { await panel.getByRole('button', { name: 'Run tests' }).click(); await idle() }
  const pick = picking(panel)
  await run()
  assert.match(await flat(panel.locator('.stats').first()), /Passed \| 4 \| Failed \| 3 \| Skipped \| 1/)

  const code = async () => {
    const show = panel.getByRole('button', { name: 'Show code' })
    if (await show.count()) await show.click()
    return panel.locator('.tests-code').innerText()
  }
  await pick('test_Fails')
  await panel.getByText('off by one: 3 != 4').first().waitFor()
  await panel.getByText('about to fail').first().waitFor()
  assert.match(await flat(panel.locator('.tests-trace')), /BrokenTest\.test_Fails\(\).*Counter\.add\(by: 3\)/s)
  await pick('testFuzz_Fails')
  const fuzz = await code()
  await pick('invariant_Small')
  await panel.getByText(/after shrinking/).waitFor()
  const invariant = await code()
  await pick('invariant_Solvent')
  await panel.getByText('Calls per target function').waitFor()
  step('unit, fuzz and invariant results with logs, traces and counterexamples')

  // Paste the generated tests into the contract, as the app suggests, and let forge judge them.
  const end = BROKEN.lastIndexOf('}')
  writeFileSync(`${root}/test/Broken.t.sol`, `${BROKEN.slice(0, end)}\n${fuzz}\n\n${invariant}\n}\n`)
  const out = JSON.parse(execFileSync('forge', ['test', '--json', '--allow-failure', '--match-test', 'test_regression'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }))
  const regressions = Object.values(out).flatMap((s) => Object.entries(s.test_results))
  assert.deepEqual(regressions.map(([n, r]) => [n, r.status]).sort(), [['test_regression_invariant_Small()', 'Failure'], ['test_regression_testFuzz_Fails()', 'Failure']])
  writeFileSync(`${root}/test/Broken.t.sol`, BROKEN)
  step('generated regression tests reproduce the failures')

  await panel.getByRole('button', { name: 'Rerun failed' }).click()
  await idle()
  assert.match(await flat(panel.locator('.stats').first()), /Passed \| 0 \| Failed \| 3/)
  await panel.getByRole('tab', { name: 'Seed sweep' }).click()
  await panel.getByLabel('Test').last().selectOption({ label: 'BrokenTest.testFuzz_Fails (fuzz)' })
  await panel.getByLabel('Seeds').fill('100')
  await panel.getByRole('button', { name: 'Run seed sweep' }).click()
  await until(async () => (await panel.locator('.tests-scroll tbody tr').count()) >= 1, 'the first seed')
  await panel.getByRole('button', { name: 'Stop sweep' }).click()
  await panel.getByRole('button', { name: 'Run seed sweep' }).waitFor()
  assert.match(await panel.getByRole('status').first().innerText(), /of 100 seeds run before stopping/)
  await panel.getByRole('tab', { name: /History/ }).click()
  await panel.getByText('Compare run').waitFor()
  step('rerun failed, seed sweep that can be stopped, history')

  await panel.getByRole('tab', { name: 'Results' }).click()
  await panel.getByRole('button', { name: 'Conditions' }).click()
  await panel.getByLabel('Fuzz runs').fill('50000000')
  await panel.getByRole('button', { name: 'Run tests' }).click()
  await until(() => inPage(() => window.studio.get().jobs.some((j) => j.code === undefined && j.args.some((a) => a.includes('50000000')))), 'the long run')
  await panel.getByRole('button', { name: 'Cancel' }).click()
  await idle()
  await panel.getByLabel('Fuzz runs').fill('')

  // A fork test against a chain that has WETH at its mainnet address.
  const url = await inPage(() => window.studio.get().node.url)
  await inPage(async () => {
    const c = await import('/src/lib/chain.ts'), s = window.studio, weth = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'
    const t = await c.deploy(s.labContract('Token'), ['Wrapped Ether', 'WETH'])
    await c.write(t, 'mint', [t.address, 5n])
    await c.rpc('anvil_setCode', weth, await c.rpc('eth_getCode', t.address, 'latest'))
    for (const slot of ['0x0', '0x1', '0x2']) await c.rpc('anvil_setStorageAt', weth, slot, await c.rpc('eth_getStorageAt', t.address, slot, 'latest'))
  })
  await panel.getByLabel('Fork URL').fill(url)
  await panel.getByLabel('Contract filter (regex)').fill('ForkTest')
  await run()
  assert.match(await flat(panel.locator('.stats').first()), /Passed \| 1 \| Failed \| 0 \| Skipped \| 0/)
  await panel.getByLabel('Fork URL').fill('')
  await panel.getByLabel('Contract filter (regex)').fill('')
  step('cancelling a long run; fork tests')

  // Forge says that both pass.
  writeFileSync(`${root}/test/Shut.t.sol`, SHUT)
  await panel.getByLabel('Contract filter (regex)').fill('^(Hollow|Half)Test$')
  await run()
  assert.match(await flat(panel.locator('.stats').first()), /Passed \| 2 \| 1 tested nothing \| Failed \| 0/)
  // The one to look at is shown without being asked for.
  const detail = panel.locator('.pad', { has: page.locator('h2.tests-title') })
  await detail.getByText('Tested nothing', { exact: true }).waitFor()
  assert.match(await flat(detail), /HollowTest[^]*Each of the [\d,]+ calls reverted, so nothing was tested\./)
  assert.deepEqual(await panel.locator('.tests-cell').evaluateAll((l) => l.map((c) => c.getAttribute('aria-label')).sort()), ['HalfTest.invariant_Small(): Passed', 'HollowTest.invariant_Small(): Tested nothing'])
  await shot('tests-nothing')
  await panel.getByRole('button', { name: 'HalfTest.invariant_Small(): Passed' }).click()
  await detail.getByText('No call of Half.put succeeded, so what it does was not tested.').waitFor()
  assert.equal(await detail.getByText('Tested nothing', { exact: true }).count(), 0)
  const home = await open('home')
  assert.match(await flat(home.locator('.stat', { hasText: 'Last test run' })), /2 passed, 0 failed \| .*1 tested nothing/)
  await open('tests')
  await panel.getByRole('tab', { name: 'Seed sweep' }).click()
  await panel.getByLabel('Test').last().selectOption({ label: 'HollowTest.invariant_Small (invariant)' })
  await panel.getByLabel('Seeds').fill('2')
  await panel.getByRole('button', { name: 'Run seed sweep' }).click()
  await until(async () => (await panel.locator('.tests-scroll tbody tr').count()) === 2, 'two seeds', 60_000)
  assert.deepEqual(await panel.locator('.tests-scroll tbody .badge').allInnerTexts(), ['Tested nothing', 'Tested nothing'])
  await panel.getByRole('tab', { name: /History/ }).click()
  assert.match(await flat(panel.locator('tr', { hasText: 'HollowTest.invariant_Small' })), /Not run → Tested nothing/)
  await panel.getByRole('tab', { name: 'Results' }).click()
  await panel.getByLabel('Contract filter (regex)').fill('')
  step('an invariant whose calls all reverted has tested nothing, and says so')

  await panel.getByLabel('Test name filter (regex)').fill('nothing_matches')
  await run()
  await panel.getByText('No test matches the filter').waitFor()
  await panel.getByRole('button', { name: 'Clear filters' }).click()
  writeFileSync(`${root}/test/Broken.t.sol`, 'pragma solidity ^0.8.20;\ncontract Broken { oops')
  await run()
  await panel.getByRole('button', { name: 'Open Problems' }).click()
  await page.locator('[data-panel="problems"] .prb-list button').first().waitFor()
  execFileSync('rm', ['-r', `${root}/test`])
  await open('tests')
  await run()
  await panel.getByText('This project has no tests').waitFor()
  step('no match, compile failure, no tests')
}

async function gas({ page, rpc, open, project }) {
  const root = await project('evm-lab')
  const p = await open('gas')
  const done = () => until(async () => !(await p.locator('.spinner').count()), 'the measurement', 60_000)
  await p.getByRole('button', { name: 'Measure gas' }).click()
  await p.getByText('Deployment gas').waitFor({ timeout: 60_000 })
  await p.getByRole('tab', { name: 'Implementations' }).click()
  await p.getByLabel('Baseline').selectOption({ label: 'SumNaive' })
  assert.match(await flat(p.locator('tbody tr', { hasText: 'add(uint256[])' })), /saves \d+\.\d%.*saves \d+\.\d%/)
  await p.getByRole('tab', { name: 'Compare' }).click()
  await p.getByLabel('Name for the current measurement').fill('before')
  await p.getByRole('button', { name: 'Save as baseline' }).click()
  await p.getByText(/No change in any of \d+ values/).waitFor()
  await becomes(async () => (await rpc('store.get', { key: 'gas-evm-lab' }))?.baselines.length, 1, 'the baseline saved')
  await p.getByRole('button', { name: 'Delete baseline before' }).click()
  await p.getByText('No baselines saved for this project.').waitFor()
  await p.getByRole('button', { name: 'Run both and compare' }).click()
  await done()
  await p.getByText(/\d+ changed, \d+ unchanged/).waitFor()
  await p.getByLabel('Optimizer runs').fill('lots')
  await p.getByRole('button', { name: 'Measure gas' }).click()
  await p.getByText('Optimizer runs must be a whole number').waitFor()
  await p.getByLabel('Optimizer runs').fill('')
  const layout = readFileSync(`${root}/src/Layout.sol`, 'utf8')
  writeFileSync(`${root}/src/Layout.sol`, 'contract { nope')
  await p.getByRole('button', { name: 'Measure gas' }).click()
  await p.locator('.error-box', { hasText: 'Fix the build or test failure' }).waitFor()
  writeFileSync(`${root}/src/Layout.sol`, layout)
  step('gas: implementations, baselines, optimizer settings, failures')

  mkdirSync(`${root}/script`)
  writeFileSync(`${root}/script/Noop.s.sol`, 'pragma solidity ^0.8.20;\ncontract Noop { function run() external pure returns (uint256) { return 1; } }\n')

  const c = await open('coverage')
  await c.getByRole('button', { name: 'Measure coverage' }).click()
  await c.getByText('Lines covered').waitFor({ timeout: 60_000 })
  const files = () => c.locator('.cov-file').allInnerTexts()
  assert.ok((await files()).every((f) => f.startsWith('src/')))
  await c.getByRole('button', { name: 'src/Layout.sol' }).click()
  await c.getByRole('button', { name: /Next uncovered line/ }).click()
  await c.locator('.code-line.active.miss').waitFor()
  assert.ok((await c.locator('.code-line.hit').count()) > 0)
  await c.getByText('Show tests and scripts').click()
  await until(async () => (await files()).some((f) => f.startsWith('script/')), 'the script in the table')
  await c.getByRole('button', { name: 'Open in editor' }).click()
  await page.locator('[data-panel="editor"] .edt-tab.on', { hasText: 'Layout.sol' }).waitFor()
  step('coverage: hits, misses, uncovered lines, filter')
}

// One function for each construct, and for each the calls that leave one way through it untaken.
const BRANCHES = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Branches {
    uint256 public n;
    function reqPassed(uint256 a) external pure { require(a > 1, "low"); } // @req-passed
    function reqFailed(uint256 a) external pure { require(a > 1, "low"); } // @req-failed
    function ifTrue(uint256 a) external pure returns (uint256 r) {
        if (a > 1) { // @if-true
            r = 1;
        } else {
            r = 2;
        }
    }
    function ifFalse(uint256 a) external pure returns (uint256 r) {
        if (!(a > 1)) { // @not-true
            r = 1;
        } else {
            r = 2;
        }
    }
    function chosen(uint256 a) external pure returns (uint256) {
        return a > 1 ? 7 : 3; // @ternary-true
    }
    function other(uint256 a) external pure returns (uint256) {
        return a > 1 ? 7 : 3; // @ternary-false
    }
    function yulTrue(uint256 a) external pure returns (uint256 r) {
        assembly {
            if gt(a, 1) { r := 1 } // @yul
        }
    }
    function skipped(uint256 a) external {
        if (a > 100) { // @no-else
            n = a;
        }
    }
    function guarded(uint256 a) external pure {
        if (a > 100) revert("big"); // @if-revert
    }
    function taken(uint256 a) external {
        if (a > 1) { // @always
            n = a;
        }
    }
    function both(uint256 a, uint256 b) external pure returns (uint256) {
        return (a > 1 ? 1 : 2) + (b > 1 ? 10 : 20); // @two
    }
    function split(uint256 a) external pure returns (uint256) {
        return a > 1 // @split
            ? 1
            : 2;
    }
    function tried(uint256 a) external view returns (uint256 r) {
        try this.reqPassed(a) { r = 1; } catch { r = 2; } // @try
    }
    function silent(uint256 a) external pure returns (uint256 s) {
        for (uint256 i; i < a; i++) s += i; // @for
        while (s > 1000) s -= 1; // @while
        if (a > 1 || a == 0) s += 1; // @or
    }
}
`
const CALLS = `pragma solidity ^0.8.20;
import {Branches} from "../src/Branches.sol";
contract BranchesTest {
    function test_one_way() public {
        Branches b = new Branches();
        b.reqPassed(5);
        try b.reqFailed(0) {} catch {}
        b.ifTrue(5);
        b.ifFalse(5);
        b.chosen(5);
        b.other(0);
        b.yulTrue(5);
        b.skipped(5);
        b.guarded(5);
        b.taken(5);
        b.both(5, 5);
        b.split(5);
        b.tried(5);
        b.silent(5);
        b.silent(0);
    }
}
`
/** What is said about each line, by its mark in the source. */
const WHY = {
  'req-passed': 'This require never failed: no test made its condition false.',
  'req-failed': 'This require never passed: its condition was never true.',
  'if-true': 'The condition of this if was never false.',
  'not-true': 'The condition of this if was never true.',
  'ternary-true': 'The condition before ? was never false.',
  'ternary-false': 'The condition before ? was never true.',
  yul: 'The condition of this if was never false.',
  'no-else': 'The condition of this if was never true.',
  'if-revert': 'The condition of this if was never true.',
  two: '2 of 4 outcomes on this line never ran.',
  split: '1 of 2 outcomes on this line never ran.',
  try: '1 of 2 outcomes on this line never ran.',
}

async function branches({ page, open, project, shot }) {
  const root = await project('starter')
  writeFileSync(`${root}/src/Branches.sol`, BRANCHES)
  writeFileSync(`${root}/test/Branches.t.sol`, CALLS)
  const lineOf = (mark) => BRANCHES.split('\n').findIndex((l) => l.endsWith(`// @${mark}`)) + 1
  const c = await open('coverage')
  assert.ok(await c.getByRole('button', { name: 'Save…' }).isDisabled(), 'nothing to save yet')
  await c.getByRole('button', { name: 'Measure coverage' }).click()
  await c.getByText('Lines covered').waitFor({ timeout: 60_000 })
  await c.getByRole('button', { name: 'src/Branches.sol' }).click()
  const row = (mark) => c.locator('.code-line').nth(lineOf(mark) - 1)
  await row('for').waitFor()
  const partial = await c.locator('.code-line.partial .code-no').allInnerTexts()
  assert.deepEqual(partial.map(Number), Object.keys(WHY).map(lineOf).sort((a, b) => a - b))
  for (const [mark, why] of Object.entries(WHY)) {
    await row(mark).click()
    assert.equal(await c.locator('.cov-why').innerText(), `Line ${lineOf(mark)}: ${why}`, mark)
    assert.equal(await row(mark).getAttribute('title'), why)
    assert.match(await row(mark).locator('.code-gutter').innerText(), /^◐ \d+×$/, 'marked in text, not by colour alone')
  }
  for (const mark of ['always', 'for', 'while', 'or']) assert.ok(!(await row(mark).getAttribute('class')).includes('partial'), mark)
  await c.getByText('Forge reports no branches for loops').waitFor()
  const next = c.getByRole('button', { name: `Next partly covered line (${Object.keys(WHY).length})` })
  await row('try').click()
  await next.click()
  const after = Object.keys(WHY).map(lineOf).sort((a, b) => a - b).find((n) => n > lineOf('try')) ?? lineOf('req-passed')
  await until(async () => (await c.locator('.code-line.active .code-no').innerText()) === String(after), 'the next partly covered line')
  await shot('coverage-branches')
  await page.setViewportSize({ width: 700, height: 800 })
  await row('ternary-true').click()
  await shot('coverage-700')
  await page.setViewportSize({ width: 1480, height: 920 })
  step('coverage: partly covered lines, and which way was never taken')

  // Saved as forge wrote it, and the figures on screen are those of that text.
  const saved = async (kind) => {
    const toast = page.locator('.toast', { hasText: `Saved to reports/${kind}-` }).last()
    const path = (await toast.innerText()).match(/reports\/[\w.-]+\.(json|lcov)/)[0]
    return { path, toast, text: readFileSync(`${root}/${path}`, 'utf8') }
  }
  await c.getByRole('button', { name: 'Save…' }).click()
  const first = await saved('coverage')
  execFileSync('forge', ['coverage', '--report', 'lcov', '--report-file', `${root}/own.lcov`], { cwd: root, stdio: 'ignore' })
  const records = (text) => text.split('end_of_record').map((r) => r.trim()).filter(Boolean).sort()
  assert.deepEqual(records(first.text), records(readFileSync(`${root}/own.lcov`, 'utf8')))
  const sum = (tag, files) => files.reduce((t, r) => t + Number(r.match(new RegExp(`^${tag}:(\\d+)`, 'm'))?.[1] ?? 0), 0)
  const src = records(first.text).filter((r) => /^SF:src\//m.test(r))
  assert.match(await flat(c.locator('.stats')), new RegExp(`Branches covered \\| [\\d.]+% \\| ${sum('BRH', src)} of ${sum('BRF', src)}`, 'i'))
  await first.toast.getByRole('button', { name: 'Open' }).click()
  await page.locator('[data-panel="editor"] .edt-tab.on', { hasText: first.path.split('/')[1] }).waitFor()
  await open('coverage')
  await c.getByRole('button', { name: 'Save…' }).click()
  await until(() => readdirSync(`${root}/reports`).length === 2, 'a second file beside the first')
  assert.equal(readFileSync(`${root}/${first.path}`, 'utf8'), first.text)
  const tree = await open('explorer')
  await tree.getByText('reports', { exact: true }).waitFor()
  step('coverage saved as lcov, opened, and never over another file')

  // A failure that names a remote URL and a place in the home folder, both of which stay out of the file.
  writeFileSync(`${root}/test/Branches.t.sol`, `pragma solidity ^0.8.20;
contract LeakTest {
    function test_leak() public pure { require(false, "at ${homedir()}/keys and https://rpc.example/v2/abcdefghijklmnop"); }
    function test_fine() public pure {}
}
`)
  const t = await open('tests')
  assert.ok(await t.getByRole('button', { name: 'Save…' }).isDisabled())
  await t.getByRole('button', { name: 'Run tests' }).click()
  await t.locator('.tests-row', { hasText: 'test_leak' }).waitFor({ timeout: 60_000 })
  await t.getByRole('button', { name: 'Save…' }).click()
  const report = await saved('tests')
  const json = JSON.parse(report.text)
  assert.deepEqual([json.format, json.version, json.label], ['foundry-studio/tests', 1, 'all tests'])
  assert.ok(json.summary.passed >= 1 && json.summary.failed === 1)
  const leak = json.tests.find((x) => x.name.startsWith('test_leak'))
  assert.deepEqual([leak.status, leak.file, leak.contract], ['Failure', 'test/Branches.t.sol', 'LeakTest'])
  assert.equal(leak.reason, 'at ~/keys and <removed>')
  assert.ok(!report.text.includes(homedir()) && !report.text.includes('rpc.example') && !report.text.includes('traces'))
  await shot('tests-saved')
  await page.setViewportSize({ width: 700, height: 800 })
  await shot('tests-700')
  await page.setViewportSize({ width: 1480, height: 920 })

  // A link where the folder should be.
  execFileSync('rm', ['-r', `${root}/reports`])
  const elsewhere = `${root}-elsewhere`
  mkdirSync(elsewhere)
  symlinkSync(elsewhere, `${root}/reports`)
  await t.getByRole('button', { name: 'Save…' }).click()
  await page.locator('.toast.error', { hasText: 'reports is a link' }).waitFor()
  assert.deepEqual(readdirSync(elsewhere), [])
  step('tests saved as JSON without URLs or home paths; a link is refused')
}

await Promise.all([withStudio(tests), withStudio(gas), withStudio(branches)])
