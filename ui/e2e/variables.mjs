// Variables by name in the debugger, read from Foundry's own, of tests, transactions and calls that nobody mines: their
// values, in which order they come, and when none may be shown.
import { execFileSync } from 'node:child_process'
import { cpSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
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
    /** Without the mark of one that has changed, which depends on what was read before. */
    value: async (name) => (await vars.locator('tr', { has: page.locator('b', { hasText: new RegExp(`^${name.replace(/[[\]().]/g, '\\$&')}$`) }) }).locator('td').nth(1).innerText()).replace(/\s+changed$/, '').trim(),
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
  // In the last round, before the 7. There has to be something to compare with.
  await until(async () => /^11\b/.test(await value('sum')), 'the values of this line')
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

  // A second run in which something else is on the stack from some step on: up to there it is the same.
  await page.route('**/rpc', async (route) => {
    if (route.request().postDataJSON().method !== 'vars.start') return route.fallback()
    const r = await (await route.fetch()).json(), steps = r.ok.steps.split('\n')
    steps[steps.length >> 1] += '1'
    r.ok.steps = steps.join('\n')
    await route.fulfill({ json: r })
  })
  await test(name)
  await d.getByText(/that run went another way than the one shown, from step [\d,]+ on, after [A-Z]+\d*\./).waitFor({ timeout: 60_000 })
  await d.getByText('such as a fork that moves on').waitFor()
  assert.equal(await vars.count(), 0)
  await d.getByLabel('Step', { exact: true }).press('Home')
  await vars.waitFor()
  await page.unroute('**/rpc')
  step('values of another run are never shown')

  // What the test and its own bases declare comes before what it has from forge-std, used or not.
  writeFileSync(join(root, 'test/Lab.t.sol'), TEST(name).replace('contract LabTest is Test {', 'contract LabTest is Based {').replace('function setUp() public { lab = new Lab(); }', 'function setUp() public { lab = new Lab(); mine = 7; }').replace('import "../src/Lab.sol";', 'import "../src/Lab.sol";\nimport {Base as Based} from "./Base.sol";'))
  writeFileSync(join(root, 'test/Base.sol'), '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\nimport "forge-std/Test.sol";\nabstract contract Base is Test { uint256 internal mine = 6; uint256 internal unused; }\n')
  await inPage(() => window.studio.build())
  await test(name, { plain: true })
  await until(async () => (await d.getByText('Without the optimizer', { exact: true }).count()) && (await flat(vars)).includes('State of LabTest'), 'the run with a base of its own', 60_000)
  const order = await flat(vars)
  const places = ['State of LabTest', 'lab', 'mine', 'State from libraries', 'IS_TEST', 'Not read or written so far: unused, '].map((t) => order.search(new RegExp(`(^|\\| )${t}`)))
  assert.ok(places.every((p, i) => p > (places[i - 1] ?? -1)), `${places}: ${order}`)
  await shot('variables-order')
  step('the variables of the project come before those of libraries')
}

const CALLED = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Called {
    uint256 public total;
    constructor(uint256 first) { total = first; }
    function work(uint256 amount) external returns (uint256 sum) {
        uint256 time = block.timestamp;
        uint256 rand = block.prevrandao % 1000;
        sum = total + amount;
        total = sum + (time + rand + block.basefee) * 0;
        emit Done(time, rand);
    }
    function ask(address who) external returns (bool ok) {
        (ok,) = who.call("");
        total = ok ? 1 : 2;
    }
    function limit() external returns (uint256 most) {
        uint256 before = total;
        most = block.gaslimit;
        total = most + before;
    }
    event Done(uint256 time, uint256 rand);
}
`
/** Calls that nobody mines: on the last block, in the place of a transaction, and deployments. */
async function ofCalls(studio) {
  const { page, project, app, inPage, node, rpc, shot } = studio
  const { d, vars, value } = parts(studio)
  const root = await project('starter')
  writeFileSync(join(root, 'src/Called.sol'), CALLED)
  await inPage(() => window.studio.build())
  // It says that it is Ethereum's main network, as a fork of it does.
  await node({ chainId: 1 })
  const nth = (text) => CALLED.split('\n').findIndex((l) => l.includes(text)) + 1
  const to = async (text) => {
    await d.getByRole('button', { name: `Breakpoint at line ${nth(text)}`, exact: true }).click({ modifiers: ['Control'] })
    await until(async () => (await d.locator('.dbg-source-head .ellipsis').innerText()).endsWith(`src/Called.sol:${nth(text)}`), `line ${nth(text)}`)
  }
  const is = async (name, wanted) => { await until(async () => (await value(name)) === wanted, `${name} to be ${wanted}`, 60_000).catch(async (e) => { throw new Error(`${e.message}\n${await flat(d.locator('.dbg-state'))}`) }) }
  const data = (fn, ...args) => app(async (c, s, [fn, args]) => c.encode(s.get().contracts.find((x) => x.name === 'Called'), fn, args.map(BigInt)), [fn, args])
  const made = await app(async (c, s) => { const x = await c.deploy(s.get().contracts.find((k) => k.name === 'Called'), [30n]); return { address: x.address, hash: x.receipt.transactionHash } })
  const from = await inPage(() => window.studio.get().accounts[0])

  // From the button beside the function, as one gets there.
  const panel = await studio.open('interact')
  await panel.locator('.interact-fn', { hasText: 'work' }).locator('.interact-fn-head').click()
  await panel.getByLabel('amount (uint256)').fill('5')
  await panel.locator('.interact-fn', { hasText: 'work' }).getByRole('button', { name: 'Debug', exact: true }).click()
  await d.getByText('Simulated call', { exact: true }).waitFor()
  await vars.waitFor({ timeout: 60_000 })
  await to('emit Done')
  await is('amount', '5')
  await is('total', '35')
  assert.equal(await app((c, s, a) => c.read({ address: a, contract: s.get().contracts.find((x) => x.name === 'Called') }, 'total').then(String), made.address), '30', 'nothing was mined')
  await shot('variables-call')
  step('a simulated call has variables')

  // A contract that the project does not know is not looked up elsewhere: see the end of this file.
  const receipt = async (hash) => until(() => rpc('rpc.call', { method: 'eth_getTransactionReceipt', params: [hash] }), 'the receipt')
  const strange = (await receipt(await rpc('rpc.call', { method: 'eth_sendTransaction', params: [{ from, data: '0x6005600c60003960056000f36001600055' }] }))).contractAddress
  await page.evaluate((t) => window.studio.debug(t), { kind: 'call', request: { from, to: made.address, data: await app((c, s, a) => c.encode(s.get().contracts.find((x) => x.name === 'Called'), 'ask', [a]), strange) } })
  await to('total = ok')
  await is('who', strange)

  // The gas limit of the block is the only thing that Foundry cannot be told, and what comes after it is not shown.
  await page.evaluate((t) => window.studio.debug(t), { kind: 'call', request: { from, to: made.address, data: await data('limit'), gas: '0x7a120' } })
  await until(async () => (await d.locator('.dbg-source-head .ellipsis').innerText()).includes(`:${nth('function limit')}`) || (await d.locator('.dbg-source-head .ellipsis').innerText()).includes(`:${nth('uint256 before')}`), 'the other call')
  await to('most = block.gaslimit')
  await until(async () => /Local, in limit/.test(await flat(vars)), 'its variables', 60_000)
  await to('total = most + before')
  await d.getByText('For a simulated call, Foundry takes the gas limit of the call for that of the block.').waitFor()
  assert.equal(await vars.count(), 0)
  step('what Foundry sees otherwise is not shown')

  // Three in one block. The second is changed and run again in its place, with the time and the number of that block.
  await rpc('rpc.call', { method: 'evm_setAutomine', params: [false] })
  const hashes = []
  for (const n of [1, 2, 3]) hashes.push(await rpc('rpc.call', { method: 'eth_sendTransaction', params: [{ from, to: made.address, data: await data('work', n), gas: '0x7a120' }] }))
  await rpc('rpc.call', { method: 'evm_mine', params: [] })
  await rpc('rpc.call', { method: 'evm_setAutomine', params: [true] })
  await rpc('rpc.call', { method: 'evm_increaseTime', params: ['0xe10'] })
  await rpc('rpc.call', { method: 'anvil_mine', params: ['0x2'] })
  const block = await rpc('rpc.call', { method: 'eth_getBlockByNumber', params: [(await receipt(hashes[0])).blockNumber, false] })
  assert.deepEqual(block.transactions, hashes)
  const again = async (calldata) => {
    await d.getByLabel('Calldata').fill(calldata)
    await d.getByRole('button', { name: 'Re-run', exact: true }).click()
    await d.getByText('Compared with the previous run').waitFor()
  }
  await page.evaluate((hash) => window.studio.debug({ kind: 'tx', hash }), hashes[1])
  await d.getByRole('button', { name: `Transaction ${hashes[1].slice(0, 10)}…` }).waitFor()
  await to('emit Done')
  await is('amount', '2')
  await is('total', '33')
  const [time, rand] = [String(Number(block.timestamp)), String(BigInt(block.mixHash) % 1000n)]
  assert.deepEqual([await value('time'), await value('rand')], [time, rand])
  await again(await data('work', 20))
  await to('emit Done')
  await is('amount', '20')
  // 30 and what the first of them added, not what the third did.
  await is('total', '51')
  assert.deepEqual([await value('time'), await value('rand')], [time, rand])
  step('an edited transaction has them as of its place in the block')

  // The deployment with another argument, which was the first transaction of all.
  await page.evaluate((hash) => window.studio.debug({ kind: 'tx', hash }), made.hash)
  await d.getByRole('button', { name: `Transaction ${made.hash.slice(0, 10)}…` }).waitFor()
  await until(async () => (await d.getByLabel('Calldata').inputValue()).endsWith('1e'), 'the code that creates it')
  await again((await d.getByLabel('Calldata').inputValue()).slice(0, -2) + '2a')
  await to('constructor')
  await is('first', '42')
  step('a changed deployment has them, too')

  // In the place of a transaction, all that came after it is looked up. Of a node of somebody else's that is a lot.
  await inPage(() => window.studio.set({ node: { ...window.studio.get().node, managed: false } }))
  await page.evaluate((hash) => window.studio.debug({ kind: 'tx', hash }), hashes[1])
  await d.getByRole('button', { name: `Transaction ${hashes[1].slice(0, 10)}…` }).waitFor()
  await again(await data('work', 21))
  await d.getByText('That takes many requests to the attached node').waitFor()
  await d.getByRole('button', { name: 'Read variables' }).click()
  await vars.waitFor({ timeout: 60_000 })
  await inPage(() => window.studio.set({ node: { ...window.studio.get().node, managed: true } }))
  step('on an attached node only when asked')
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

// What the app's programs want from the network. Nothing gets through.
const wanted = []
const proxy = createServer((c) => c.once('data', (d) => { wanted.push(String(d).split('\r\n')[0]); c.end('HTTP/1.1 403 Forbidden\r\n\r\n') }).on('error', () => {}))
await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
const env = { HTTPS_PROXY: `http://127.0.0.1:${proxy.address().port}`, NO_PROXY: '127.0.0.1,localhost' }
await Promise.all([ofTests, ofTransactions, ofCalls].map((f) => withStudio(f, { width: 1600, height: 1000, env })))
proxy.close()
assert.deepEqual(wanted, [])
step('no service is asked about the contracts in a run')
