// Variables by name in the debugger, read from Foundry's own: their values, and when none may be shown.
import { execFileSync } from 'node:child_process'
import { cpSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, flat, step, until, withStudio } from './harness.mjs'

const LAB = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Lab {
    struct Point { uint128 x; string name; }
    uint256 public total;
    address public last;
    mapping(address => uint256) public balanceOf;
    uint256[] public list;
    function work(uint256 amount) external returns (uint256 sum) {
        Point memory p = Point({x: uint128(amount), name: "dot"});
        for (uint256 i = 0; i < 3; i++) {
            sum += p.x + i;
        }
        balanceOf[msg.sender] = sum;
        last = msg.sender;
        list.push(sum);
        total = sum + 1;
    }
}
`
const TEST = (name) => `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import "forge-std/Test.sol";
import "../src/Lab.sol";
contract LabTest is Test {
    Lab lab;
    function setUp() public { lab = new Lab(); }
    function ${name}() public { lab.work(5); assertEq(lab.total(), 0); }
}
`
const at = (text) => LAB.split('\n').findIndex((l) => l.includes(text)) + 1
/** Sessions of Forge for this test. */
const running = (name) => execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).split('\n').filter((l) => /forge test --debug /.test(l) && l.includes(name) && !l.includes('--dump')).length

const parts = ({ page, inPage }) => {
  const d = page.locator('[data-panel="debugger"]')
  const vars = d.locator('.dbg-vars')
  return {
    d, vars,
    value: async (name) => (await vars.locator('tr', { has: page.locator('b', { hasText: new RegExp(`^${name.replace(/[[\]().]/g, '\\$&')}$`) }) }).locator('td').nth(1).innerText()).trim(),
    line: () => d.locator('.dbg-source-head .ellipsis').innerText(),
    /** Goes on to a line of src/Lab.sol, and waits for the variables of that step. */
    to: async (text) => {
      await d.getByRole('button', { name: `Breakpoint at line ${at(text)}`, exact: true }).click({ modifiers: ['Control'] })
      await until(async () => (await d.locator('.dbg-source-head .ellipsis').innerText()).endsWith(`src/Lab.sol:${at(text)}`), `line ${at(text)}`)
    },
    test: (name, opts = {}) => inPage(([name, opts]) => window.studio.debug({ kind: 'test', name: `LabTest.${name}`, labels: {}, opts: { matchContract: '^LabTest$', matchTest: `^${name}\\(`, ...opts } }), [name, opts]),
  }
}

async function ofTests(studio) {
  const { page, project, inPage, shot, rpc } = studio
  const { d, vars, value, to, test, line } = parts(studio)
  const root = await project('starter'), name = `test_work${process.pid}`
  writeFileSync(join(root, 'src/Lab.sol'), LAB)
  writeFileSync(join(root, 'test/Lab.t.sol'), TEST(name))
  await inPage(() => window.studio.build())
  await test(name)
  await vars.waitFor({ timeout: 60_000 })
  await vars.getByText('The optimizer is on').waitFor()
  // Without it, every value is that of its line.
  await vars.getByRole('button', { name: 'Run without it' }).click()
  await d.getByText('Without the optimizer', { exact: true }).waitFor({ timeout: 60_000 })
  await vars.getByText('Compiled without the optimizer').waitFor({ timeout: 60_000 })
  // It opens where the test fails, after all of this has run.
  for (let k = 0; !(await line()).includes('src/Lab.sol') && k < 40; k++) { await page.keyboard.press('Control+F11'); await page.waitForTimeout(30) }
  await to('balanceOf[msg.sender] = sum')
  await until(async () => (await value('sum')) === '18', 'the sum')
  assert.equal(await value('p'), '{ x: 5, name: "dot" }')
  assert.equal(await value('amount'), '5')
  assert.match(await flat(vars), /Local, in work/)
  assert.match(await flat(vars), /None has been read or written so far/)
  await page.keyboard.press('F10')
  await until(async () => /balanceOf\[0x[0-9a-f]{40}\]/.test(await vars.innerText()), 'the entry of the mapping, written now')
  await to('total = sum + 1')
  await until(async () => /0x[0-9a-f]{40}/i.test(await value('last')), 'the state')
  await vars.getByText('1 element', { exact: true }).waitFor()
  await vars.getByText('Not read or written so far: total.').waitFor()
  await shot('variables')
  step('locals, structs, state and entries of mappings, line by line')

  const look = vars.getByLabel('Look up a variable')
  await look.fill('list[0]')
  await look.press('Enter')
  // An element belongs to its array, and is shown there.
  await until(async () => (await vars.innerText()).includes('list[0]') && (await value('list[0]')) === '18', 'the element')
  await look.fill('nothing')
  await look.press('Enter')
  await vars.locator('.dbg-looks li', { hasText: 'nothing' }).filter({ hasText: /no .*variable named|not/i }).waitFor()
  await vars.getByRole('button', { name: 'Clear' }).click()
  assert.equal(await vars.locator('.dbg-looks li').count(), 0)

  // What has changed is marked, and only that.
  await to('sum += p.x + i')
  // There has to be something to compare with.
  await until(async () => /^\d+/.test(await value('sum')), 'the values of this line')
  await page.keyboard.press('F10')
  await until(async () => (await vars.locator('tr.changed b').allInnerTexts()).join() !== '', 'a mark')
  const marked = await vars.locator('tr.changed b').allInnerTexts()
  assert.ok(marked.every((n) => ['sum', 'i'].includes(n)), marked.join())
  step('a variable can be looked up, and what changes is marked')

  // Another run took the place of this session, as from a second window: it opens again by itself.
  await rpc('vars.start', { id: 1, hash: `0x${'1'.repeat(64)}` }).catch(() => {})
  await until(() => running(name) === 0, 'the session to be gone')
  await to('total = sum + 1')
  await until(async () => (await vars.count()) === 1 && (await value('sum')) === '18', 'the variables again', 30_000)

  // At the end of a function its variables are gone from the stack, and something else is there.
  await d.getByRole('tab', { name: 'Opcodes', exact: true }).click()
  await to('total = sum + 1')
  for (let k = 0; k < 60; k++) await page.keyboard.press('ArrowRight')
  await until(async () => /^(LabTest|Lab) /.test(await line()), 'the end of the call')
  assert.doesNotMatch(await vars.innerText().catch(() => ''), /sum\s+uint256\s+(64|128|0)\b/)
  // Another tab does not end the session, and coming back shows them at once.
  assert.equal(running(name), 1)
  await d.getByRole('tab', { name: /^Memory/ }).click()
  assert.equal(await vars.isVisible(), false)
  assert.equal(running(name), 1)
  await d.getByRole('tab', { name: 'Variables' }).click()
  await vars.waitFor()
  await d.getByRole('tab', { name: 'Lines', exact: true }).click()

  await test(name, { viaIr: true })
  await vars.getByText('Your settings compile via IR').waitFor({ timeout: 90_000 })
  await vars.getByRole('button', { name: 'Run without it' }).waitFor()
  assert.equal(running(name), 1, 'one session at a time')
  await inPage(() => window.studio.set({ debugTarget: null }))
  await until(() => running(name) === 0, 'the session to end with its run')
  step('one session, which lasts as long as its run; via IR it says why there is nothing')

  // A second run that goes another way.
  await page.route('**/rpc', async (route) => {
    if (route.request().postDataJSON().method !== 'vars.at') return route.fallback()
    const r = await (await route.fetch()).json()
    r.ok.at.gas += 1
    await route.fulfill({ json: r })
  })
  await test(name)
  await d.getByText('that run went another way than the one shown').waitFor({ timeout: 60_000 })
  assert.equal(await vars.count(), 0)
  await page.unroute('**/rpc')
  step('values of another run are never shown')
}

async function ofTransactions(studio) {
  const { page, project, app, inPage, node, open, dir, shot } = studio
  const { d, vars, value, to } = parts(studio)
  const root = await project('starter')
  writeFileSync(join(root, 'src/Lab.sol'), LAB)
  await inPage(() => window.studio.build())
  await node()
  const debug = async (hash) => {
    await inPage((hash) => window.studio.debug({ kind: 'tx', hash }), hash)
    await d.getByRole('button', { name: `Transaction ${hash.slice(0, 10)}…` }).waitFor()
  }
  const hash = await app(async (c, s) => {
    const x = await c.deploy(s.get().contracts.find((k) => k.name === 'Lab'))
    return (await c.write(x, 'work', [7n])).transactionHash
  })
  await debug(hash)
  await vars.waitFor({ timeout: 60_000 })
  await to('total = sum + 1')
  await until(async () => (await value('amount')) === '7', 'the argument')
  assert.equal(await vars.getByRole('button', { name: 'Run without it' }).count(), 0, 'what was deployed cannot be compiled another way')
  await until(async () => (await vars.innerText()).includes('balanceOf[0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266]'), 'the entry')
  assert.match(await vars.innerText(), /· Alice/)
  await shot('variables-transaction')
  step('a mined transaction has variables, too')

  const other = await app(async (c, s) => (await c.deploy(s.labContract('Layout'))).receipt.transactionHash)
  await debug(other)
  await d.getByRole('tab', { name: 'Variables' }).click()
  await d.getByText('None of this code comes from the open project').waitFor()

  await inPage(() => window.studio.debug({ kind: 'code', asm: 'PUSH1 1\nSTOP' }))
  await d.getByText('Bytecode playground', { exact: true }).waitFor()
  await d.getByRole('tab', { name: 'Variables' }).click()
  await d.getByText('Bytecode has no variables.').waitFor()

  // On a node of somebody else's each request may count.
  await inPage(() => window.studio.set({ node: { ...window.studio.get().node, managed: false } }))
  await debug(hash)
  await d.getByText('That takes many requests to the attached node').waitFor()
  assert.equal(execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).includes(`cast run ${hash}`), false)
  await d.getByRole('button', { name: 'Read variables' }).click()
  await vars.waitFor({ timeout: 60_000 })
  await inPage(() => window.studio.set({ node: { ...window.studio.get().node, managed: true } }))

  // The same transaction in a project of somebody else's: nothing is compiled unasked.
  const theirs = join(dir, 'theirs')
  cpSync(root, theirs, { recursive: true })
  await inPage((p) => window.studio.openProject(p), theirs)
  await until(() => inPage(() => window.studio.get().trust !== null), 'what it may do')
  await inPage(() => window.studio.openPanel('chain'))
  await debug(hash)
  await d.getByRole('tab', { name: 'Variables' }).click()
  await d.getByText('you have not said that you trust it').waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0)
  await d.getByRole('button', { name: 'Review' }).click()
  await page.getByRole('dialog', { name: 'Do you trust this project?' }).getByRole('button', { name: 'Trust and continue' }).click()
  await vars.waitFor({ timeout: 60_000 })
  await open('debugger')
  step('none for code from elsewhere, and none unasked on an attached node or in a project that is not trusted')
}

await Promise.all([ofTests, ofTransactions].map((f) => withStudio(f, { width: 1600, height: 1000 })))
