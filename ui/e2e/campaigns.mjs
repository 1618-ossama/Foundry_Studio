// Fuzz and invariant campaigns with a corpus, and symbolic invariants. Expected values are worked out
// in the comments.
import { existsSync, writeFileSync } from 'node:fs'
import { assert, fits, flat, step, until, withStudio } from './harness.mjs'

// Only `inc` moves the counter, so the shortest sequence that breaks `invariant_Under3` is three of
// them. `invariant_Never` cannot break, which keeps the campaign running until its time is up.
const COUNT = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";

contract Count {
    uint256 public n;
    uint256 public other;

    function inc() external {
        n++;
    }

    function noise(uint8 x) external {
        if (x > 100) other += x;
    }
}

contract CountTest is Test {
    Count c;

    function setUp() public {
        c = new Count();
        targetContract(address(c));
    }

    function invariant_Under3() public view {
        assertLt(c.n(), 3);
    }

    function invariant_Never() public view {
        assertLt(c.n(), type(uint256).max);
    }
}
`
// The gate opens after \`a\` with the one right key and then \`b\`: two calls, so one is not enough.
const GATE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";

contract Gate {
    uint256 public stage;

    function a(uint256 k) external {
        if (k == 0xdeadbeef1234 && stage == 0) stage = 1;
    }

    function b() external {
        if (stage == 1) stage = 2;
    }
}

contract GateTest is Test {
    Gate g;

    function setUp() public {
        g = new Gate();
        targetContract(address(g));
        targetSender(address(0xB0B));
    }

    function invariant_NeverOpen() public view {
        assertLt(g.stage(), 2);
    }
}
`

async function campaigns({ page, project, inPage, open, shot }) {
  const p = await open('tests')
  const root = await project('starter')
  writeFileSync(`${root}/test/Count.t.sol`, COUNT)
  await inPage(() => window.studio.build())
  // Forge keeps what reaches new code, which need not include a sequence that breaks the invariant. With this seed it does.
  await p.getByRole('button', { name: 'Conditions' }).click()
  await p.getByLabel('Fuzz seed').fill('0x1')
  await p.getByRole('button', { name: 'Conditions' }).click()
  await p.getByRole('tab', { name: 'Campaigns' }).click()
  await p.getByLabel('Campaign test').selectOption({ label: 'CountTest: 2 invariants' })
  await p.getByText('Nothing kept yet').waitFor({ timeout: 60_000 })
  await p.getByLabel('Time limit (s)').fill('0')
  assert.ok(await p.getByRole('button', { name: 'Run campaign' }).isDisabled())
  await p.getByLabel('Time limit (s)').fill('12')
  await p.getByRole('button', { name: 'Run campaign' }).click()
  await p.getByRole('button', { name: 'Stop' }).waitFor()
  // Figures arrive while it runs: the first after five seconds.
  await p.getByText('Calls executed').first().waitFor({ timeout: 30_000 })
  assert.ok(await p.getByRole('button', { name: 'Stop' }).count(), 'still running when the first report is drawn')
  assert.ok(await p.getByRole('button', { name: 'Run tests' }).isDisabled())
  await p.getByText('Campaign finished.').waitFor({ timeout: 40_000 })
  // Both invariants of the contract run; only the first can break, at three calls.
  await p.getByText('assertion failed: 3 >= 3').first().waitFor()
  step('a campaign reports coverage while it runs, then its totals')

  // A saved failure would be replayed instead of searching, and end the next campaign at once.
  await shot('campaign-finished')
  await p.getByText('Forge has saved a failure').waitFor({ timeout: 30_000 })
  await p.getByRole('button', { name: 'Forget saved failures' }).click()
  await p.getByText('Forge has saved a failure').waitFor({ state: 'detached' })
  await p.getByLabel('Time limit (s)').fill('300')
  await p.getByRole('button', { name: 'Run campaign' }).click()
  await p.getByText('Calls executed').first().waitFor({ timeout: 30_000 })
  await shot('campaign-running')
  await p.getByRole('button', { name: 'Stop' }).click()
  await p.getByText(/^Stopped\./).waitFor()
  assert.equal(await inPage(() => window.studio.get().jobs.filter((j) => j.code === undefined && j.set?.includes('STUDIO_CAMPAIGN')).length), 0)
  // Figures stay after stopping, also when the panel is closed and opened again.
  await p.getByRole('tab', { name: 'Results' }).click()
  await p.getByRole('tab', { name: 'Campaigns' }).click()
  await p.getByText('Calls executed').first().waitFor()
  step('stopping a campaign keeps what was reported')

  await p.getByText(/^Corpus: \d+ entr/).waitFor()

  // An entry with at least three `inc` calls breaks the invariant; its shortest form is exactly those.
  const breaking = await inPage(async () => {
    const { useCampaigns } = await import('/src/panels/tests-campaigns-state.ts')
    return useCampaigns.getState().corpus.data.entries.findIndex((e) => e.sequence.filter((c) => c.decoded?.call === 'Count.inc()').length >= 3)
  })
  assert.ok(breaking >= 0, 'an entry that breaks the invariant')
  const row = p.locator('.cmp-entries > li').nth(breaking)
  await row.locator('.cmp-entry').click()
  assert.match(await flat(row), /Count\.inc\(\)/)
  await row.getByRole('button', { name: 'Replay' }).first().click()
  await row.getByText('invariant_Under3', { exact: false }).waitFor({ timeout: 30_000 })
  assert.match(await flat(row.getByRole('status')), /^Fails/)
  await row.getByRole('button', { name: 'Minimise', exact: true }).click()
  await row.getByText(/Minimised: 3 of \d+ calls/).waitFor({ timeout: 30_000 })
  const shorter = row.locator('.cmp-shorter')
  assert.deepEqual((await shorter.locator('.tests-steps b').allInnerTexts()).length, 3)
  assert.equal((await flat(shorter.locator('.tests-steps'))).match(/\.inc\(\)/g).length, 3)
  await shorter.getByRole('button', { name: 'Replay' }).click()
  await shorter.getByRole('status').waitFor({ timeout: 30_000 })
  await shot('campaign-corpus')
  await page.setViewportSize({ width: 700, height: 920 })
  await fits(p.locator('.cmp'), 'campaigns at 700 px')
  await p.locator('.cmp').evaluate((e) => e.scrollTo(0, 0))
  await shot('campaign-narrow')
  await page.setViewportSize({ width: 1480, height: 920 })
  step('corpus entries are decoded, replayed and minimised')

  await shorter.getByRole('button', { name: 'Debug opcodes' }).click()
  const d = page.locator('[data-panel="debugger"]')
  await d.getByRole('tab', { name: /Call frames/ }).click({ timeout: 60_000 })
  await until(async () => (await flat(d.locator('.dbg-frames'))).match(/\.inc\(\)/g)?.length === 3, 'three calls of inc in the debugger', 30_000)
  // Read once for the recording and once for the variables, which may still be on their way.
  await until(() => !existsSync(`${root}/test/StudioReplay.t.sol`), 'the temporary test to be gone', 30_000)
  step('an entry opens in the debugger')

  await open('tests')
  await p.getByRole('button', { name: 'Minimise corpus' }).click()
  const deleting = p.getByRole('button', { name: 'Delete corpus' })
  await until(() => deleting.isDisabled(), 'nothing to be deleted meanwhile')
  await page.getByText(/^Kept \d+ of \d+ entries$/).waitFor({ timeout: 30_000 })
  await deleting.and(p.locator(':enabled')).waitFor()
  await p.getByRole('button', { name: 'Delete corpus' }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await p.getByText('Nothing kept yet').waitFor()
  step('the corpus can be minimised and deleted')

  // A fuzz test: one input per entry.
  writeFileSync(`${root}/test/Small.t.sol`, 'pragma solidity ^0.8.20;\nimport {Test} from "forge-std/Test.sol";\ncontract SmallTest is Test { function testFuzz_Small(uint256 x) public pure { if (x % 3 == 0) assertLt(x, 1000); } }\n')
  await inPage(() => window.studio.build())
  await p.getByLabel('Campaign test').selectOption({ label: 'SmallTest.testFuzz_Small (fuzz)' })
  await p.getByLabel('Time limit (s)').fill('3')
  await p.getByRole('button', { name: 'Run campaign' }).click()
  await p.getByText('Campaign finished.').waitFor({ timeout: 40_000 })
  await p.getByText('Forge reported no figures').waitFor()
  await p.locator('.cmp-entry').first().waitFor({ timeout: 30_000 })
  assert.match(await p.locator('.cmp-entry').first().innerText(), /testFuzz_Small\(\d+\)/)
  step('a fuzz campaign and its corpus')

  // Every call reverts, so it passes whatever the contract does.
  writeFileSync(`${root}/test/Shut.t.sol`, 'pragma solidity ^0.8.20;\nimport {Test} from "forge-std/Test.sol";\ncontract Shut { bool open; uint256 public n; function put(uint256 x) external { require(open, "closed"); n = x; } }\ncontract ShutTest is Test { Shut s; function setUp() public { s = new Shut(); targetContract(address(s)); } function invariant_Zero() public view { assertEq(s.n(), 0); } }\n')
  await inPage(() => window.studio.build())
  await p.getByLabel('Campaign test').selectOption({ label: 'ShutTest.invariant_Zero (invariant)' })
  await p.getByRole('button', { name: 'Run campaign' }).click()
  await p.getByText('Campaign finished.').waitFor({ timeout: 40_000 })
  await p.getByText('Tested nothing', { exact: true }).waitFor()
  await p.getByText(/^Each of the [\d,]+ calls reverted, so nothing was tested\.$/).waitFor()
  await shot('campaign-nothing')
  step('a campaign whose calls all reverted has tested nothing')
}

async function symbolic({ page, rpc, project, inPage, open, shot }) {
  if (!(await rpc('symbolic.solvers')).length) return console.log('SKIPPED symbolic invariants: no SMT solver is installed (for example z3)')
  const p = await open('tests')
  const root = await project('starter')
  writeFileSync(`${root}/test/Gate.t.sol`, GATE)
  await inPage(() => window.studio.build())
  await p.getByRole('tab', { name: 'Symbolic' }).click()
  await p.getByLabel('Property').selectOption({ label: 'GateTest.invariant_NeverOpen()' })
  await p.getByLabel('Calls per sequence').fill('2')
  await p.getByRole('button', { name: 'Prove' }).click()
  await p.locator('.sym-item').waitFor({ timeout: 90_000 })
  assert.match(await p.locator('.sym-item').innerText(), /^Broken/)
  // 0xdeadbeef1234 = 244837814047284
  assert.match(await flat(p.locator('.tests-steps')), /Gate\.a\(244837814047284.*Gate\.b\(\)/s)
  await p.getByText('The solver found this sequence.').waitFor()
  await p.getByRole('button', { name: 'Show code' }).click()
  assert.match(await p.locator('.tests-code').innerText(), /invariant_NeverOpen\(\);/)
  await shot('symbolic-invariant')
  await page.setViewportSize({ width: 700, height: 920 })
  await shot('symbolic-invariant-narrow')
  await page.setViewportSize({ width: 1480, height: 920 })
  step('a symbolic invariant shows the sequence that breaks it')

  await p.getByRole('button', { name: 'Debug opcodes' }).click()
  const d = page.locator('[data-panel="debugger"]')
  await d.getByRole('tab', { name: /Call frames/ }).click({ timeout: 60_000 })
  await until(async () => /invariant_NeverOpen/.test(await flat(d.locator('.dbg-frames'))), 'the invariant in the debugger', 30_000)
  step('the sequence opens in the debugger')

  // The saved failure is replayed instead of a search, until it is forgotten.
  await open('tests')
  await p.getByRole('button', { name: 'Prove' }).click()
  await p.getByText('Forge replayed a failure it had saved').waitFor({ timeout: 90_000 })
  await p.getByRole('button', { name: 'Forget saved failures' }).click()
  await p.getByText('Saved failures forgotten.').waitFor()
  // One call cannot open the gate, whatever the fuzzer does with one-call sequences.
  await inPage(async () => {
    const { useTests } = await import('/src/panels/tests-state.ts')
    useTests.setState((s) => ({ form: { ...s.form, invariantRuns: '1', invariantDepth: '1' } }))
  })
  await p.getByLabel('Calls per sequence').fill('1')
  await p.getByRole('button', { name: 'Prove' }).click()
  await p.getByText('No sequence of up to 1 calls breaks it').waitFor({ timeout: 90_000 })
  step('forgetting a saved failure, and an invariant that holds within the bound')
}

await Promise.all([withStudio(campaigns), withStudio(symbolic)])
