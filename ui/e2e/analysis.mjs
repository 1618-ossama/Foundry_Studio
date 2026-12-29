// Mutation and symbolic testing. Expected values are worked out in the comments.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { assert, flat, step, until, withStudio, sleep } from './harness.mjs'

const LIMIT = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Limit {
    function over(uint256 a) external pure returns (bool) {
        return a > 10;
    }
}
`
const limitTest = (body) => `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Limit} from "../src/Limit.sol";
contract LimitTest { function test_Over() public { Limit l = new Limit(); ${body} } }
`

async function mutation({ page, open, project, inPage, shot }) {
  const root = await project('starter')
  const write = (path, text) => writeFileSync(`${root}/${path}`, text)
  write('src/Limit.sol', LIMIT)
  write('test/Limit.t.sol', limitTest('require(l.over(11)); require(!l.over(9));'))
  await inPage(() => window.studio.build())
  const p = await open('tests')
  await p.getByRole('tab', { name: 'Mutation' }).click()
  const start = async () => {
    await p.getByRole('button', { name: 'Test the tests' }).click()
    await until(async () => !(await p.getByRole('button', { name: /^Stop/ }).count()), 'mutation testing', 60_000)
  }
  await p.getByLabel('Contract file').selectOption('src/Limit.sol')
  await start()
  // Nothing tests exactly 10, the only number for which `>` and `>=` differ.
  const item = p.locator('.mut-item', { hasText: 'a >= 10' })
  await item.click()
  assert.match(await flat(item), /a > 10.*a >= 10/s)
  await p.getByText('Test the boundary').waitFor()
  assert.match(await flat(p.locator('.mut-side .code-line.active')), /return a > 10;/)
  const [caught, tried] = (await p.locator('.mut-side .code-line.active .code-gutter').innerText()).split('/').map(Number)
  assert.equal(tried - caught, await p.locator('.mut-item').count(), 'the counts beside the line agree with the list')
  await shot('mutation')

  await p.getByRole('button', { name: 'Save…' }).click()
  const toast = page.locator('.toast', { hasText: 'Saved to reports/mutation-' })
  const path = (await toast.innerText()).match(/reports\/[\w.-]+\.json/)[0]
  const saved = JSON.parse(readFileSync(`${root}/${path}`, 'utf8'))
  assert.deepEqual([saved.format, saved.version, saved.file, saved.filteredTests], ['foundry-studio/mutation', 1, 'src/Limit.sol', false])
  assert.equal(saved.survivors.length, saved.summary.survived)
  assert.ok(saved.survivors.some((s) => s.mutant === 'a >= 10' && s.line === 5))
  step('the mutation result saved as a file')

  // Marked as equivalent, it leaves the score, also after the file has moved, until its function changes.
  const score = async () => (await p.locator('.mut-summary').innerText()).replace(/\s+/g, ' ')
  const missed = async () => Number(/Missed (\d+)/.exec(await score())[1])
  const all = await missed()
  await p.getByRole('button', { name: 'Mark as equivalent' }).click()
  await until(async () => (await missed()) === all - 1, 'one less missed')
  assert.match(await score(), /Without the equivalent \d+% 1 marked by you/)
  await p.getByRole('button', { name: 'Save…' }).click()
  await until(() => readdirSync(`${root}/reports`).length === 2, 'the second file')
  const marked = readdirSync(`${root}/reports`).map((f) => JSON.parse(readFileSync(`${root}/reports/${f}`, 'utf8')).survivors.filter((s) => s.equivalent).map((s) => s.mutant))
  assert.deepEqual(marked.sort((a, b) => a.length - b.length), [[], ['a >= 10']], 'the file says what is marked')
  await p.getByRole('region', { name: /equivalent$/ }).locator('.mut-item', { hasText: 'a >= 10' }).waitFor()
  await shot('mutation-equivalent')
  write('src/Limit.sol', `// One more line.\n${LIMIT}`)
  // With the marks slow to read, a new result must still not show for a moment as if nothing were marked.
  await page.route('**/rpc', async (route) => {
    if (route.request().postData()?.includes('"store.get"')) await sleep(1000)
    await route.continue()
  })
  await start()
  assert.equal(await missed(), all - 1, 'the mark holds when the line moves')
  await page.unroute('**/rpc')
  await p.locator('.mut-item', { hasText: 'a >= 10' }).click()
  await p.getByRole('button', { name: 'Not equivalent' }).click()
  await until(async () => (await missed()) === all, 'the mark taken back')
  await p.locator('.mut-item', { hasText: 'a >= 10' }).click()
  await p.getByRole('button', { name: 'Mark as equivalent' }).click()
  await until(async () => (await missed()) === all - 1, 'marked again')
  write('src/Limit.sol', LIMIT.replace('return a > 10;', 'a += 0; return a > 10;'))
  await start()
  assert.doesNotMatch(await score(), /marked by you/)
  write('src/Limit.sol', LIMIT)
  step('a change marked as equivalent stays marked until its function changes')

  write('test/Limit.t.sol', limitTest('require(l.over(11)); require(!l.over(10)); require(!l.over(9));'))
  await start()
  assert.equal(await p.locator('.mut-item', { hasText: 'a >= 10' }).count(), 0, 'the boundary test catches it')
  step('a missing boundary test is found, and adding it catches the mutant')

  write('test/Limit.t.sol', limitTest('require(l.over(1));'))
  await start()
  await p.getByText('The tests have to pass').waitFor()
  write('test/Limit.t.sol', limitTest('require(l.over(11));'))
  await p.getByLabel('Contract file').selectOption('src/Vault.sol')
  const before = readFileSync(`${root}/src/Vault.sol`, 'utf8')
  await p.getByRole('button', { name: 'Test the tests' }).click()
  await page.waitForTimeout(700)
  await p.getByRole('button', { name: 'Stop' }).click()
  await p.getByRole('button', { name: 'Test the tests' }).waitFor()
  assert.equal(await p.locator('.error-box').count(), 0, 'stopping is not an error')
  assert.equal(readFileSync(`${root}/src/Vault.sol`, 'utf8'), before)
  await start()
  await p.locator('.mut-item').first().waitFor()
  await shot('mutation-vault')
  step('failing tests, stopping, and another file')
}

const PROPERTIES = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Test} from "forge-std/Test.sol";
contract Fee {
    function fee(uint256 a) public pure returns (uint256) {
        if (a == 123456789) return 0;
        return a / 100;
    }
}
contract FeeProperties is Test {
    Fee f = new Fee();
    uint256 k;
    function check_NeverMore(uint128 a) public view { assertLe(f.fee(a), a); }
    function check_AlwaysPaid(uint256 a) public view {
        vm.assume(a >= 100);
        assertGt(f.fee(a), 0);
    }
    function check_Loop(uint256 n) public {
        for (uint256 i; i < n; i++) k += 1;
        assertLt(k, 100000);
    }
    function check_Bytes(bytes memory d) public pure { assertTrue(d.length < 1 || d[0] != 0x42); }
}
`

async function symbolic({ page, rpc, open, project, inPage, shot }) {
  const p = await open('tests')
  const root = await project('starter')
  await p.getByRole('tab', { name: 'Symbolic' }).click()
  // The state without a solver, whether or not this machine has one.
  await p.getByRole('button', { name: 'Prove' }).waitFor()
  await p.getByRole('tab', { name: 'Results' }).click()
  await page.route('**/rpc', (r) => (r.request().postData().includes('symbolic.solvers') ? r.fulfill({ json: { ok: [] } }) : r.continue()))
  await p.getByRole('tab', { name: 'Symbolic' }).click()
  await p.getByText('No solver found.').waitFor()
  assert.ok(await p.getByRole('button', { name: 'Prove' }).isDisabled())
  await page.unroute('**/rpc')
  if (!(await rpc('symbolic.solvers')).length) return console.log('SKIPPED symbolic testing: no SMT solver is installed (for example z3)')
  await p.getByRole('button', { name: 'Check again' }).click()

  const done = () => until(async () => !(await p.getByRole('button', { name: /^Stop/ }).count()) && (await p.locator('.sym-item').count()), 'the solver', 60_000)
  const item = (name) => p.locator('.sym-item', { hasText: name })
  await p.getByRole('button', { name: 'Prove' }).click()
  await done()
  assert.deepEqual(await p.locator('.sym-item .badge').allInnerTexts(), ['Holds', 'Holds'], 'the sample is right')
  step('no solver, then the properties of the sample')

  writeFileSync(`${root}/test/Fee.t.sol`, PROPERTIES)
  await inPage(() => window.studio.build())
  await p.getByLabel('Seconds per question').fill('0')
  assert.ok(await p.getByRole('button', { name: 'Prove' }).isDisabled())
  await p.getByLabel('Seconds per question').fill('10')
  await p.getByRole('button', { name: 'Prove' }).click()
  await until(async () => (await p.locator('.sym-item').count()) === 6, 'six properties', 60_000)
  await done()
  for (const [name, outcome] of [['check_NeverMore', 'Holds'], ['check_AlwaysPaid', 'Broken'], ['check_Loop', 'Undecided'], ['check_Bytes', 'Broken']]) assert.match(await item(name).innerText(), new RegExp(`^${outcome}`), name)
  // The one input of 2^256 that random testing would not hit.
  await item('check_AlwaysPaid').click()
  assert.match(await p.locator('.sym-args').innerText(), /check_AlwaysPaid\(123456789/)
  await p.getByText('this is a real failure').waitFor()
  await shot('symbolic')
  await item('check_Loop').click()
  await p.getByText('usually because of a loop').waitFor()
  await item('check_Bytes').click()
  await p.getByText('only tried at limited lengths').waitFor()
  step('holds, broken and undecided, each explained')

  await item('check_AlwaysPaid').click()
  await p.getByRole('button', { name: 'Debug opcodes' }).click()
  const d = page.locator('[data-panel="debugger"]')
  await until(async () => /Fee\.t\.sol:16/.test(await flat(d.locator('.dbg-source-head'))), 'the failed assertion in the debugger', 30_000)
  await d.getByRole('tab', { name: /Call frames/ }).click()
  assert.match(await flat(d.locator('.dbg-frames')), /FeeProperties\.check_AlwaysPaid\(123456789\).*Fee\.fee\(123456789\)/s)
  step('the counterexample opens in the debugger')

  await open('tests')
  await p.getByLabel('Property').selectOption({ label: 'FeeProperties.check_NeverMore(uint128)' })
  await p.getByRole('button', { name: 'Prove' }).click()
  await until(async () => (await p.locator('.sym-item').count()) === 1, 'one property')
  assert.match(await item('check_NeverMore').innerText(), /^Holds/)
  // The regression test has to compile, and fail like the property.
  await p.getByLabel('Property').selectOption({ label: 'FeeProperties.check_AlwaysPaid(uint256)' })
  await p.getByRole('button', { name: 'Prove' }).click()
  await item('check_AlwaysPaid').waitFor()
  await p.getByRole('button', { name: 'Show code' }).click()
  const code = await p.locator('.tests-code').innerText()
  writeFileSync(`${root}/test/Fee.t.sol`, PROPERTIES.replace(/\}\n$/, `${code}\n}\n`))
  const result = await rpc('forge.test', { matchContract: '^FeeProperties$' })
  const tests = Object.values(result)[0].test_results
  assert.deepEqual(Object.keys(tests), ['test_regression_check_AlwaysPaid()'])
  assert.match(tests['test_regression_check_AlwaysPaid()'].reason, /0 <= 0/)
  step('one property at a time, and a regression test that fails the same way')
}

await Promise.all([withStudio(mutation), withStudio(symbolic)])
