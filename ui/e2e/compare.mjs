// Two executions side by side: transactions, replays with other inputs and code, and a test across an edit.
// Also storage lookups by string and bytes mapping keys, checked against cast.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { assert, flat, step, until, withStudio } from './harness.mjs'

const SOURCE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Sink {
    uint256 public seen;

    function note(uint256 v) external {
        seen += v;
    }
}

contract Branch {
    Sink public immutable sink;
    uint256 public total;

    event Big(uint256 v);
    event Small(uint256 v);

    constructor(Sink s) {
        sink = s;
    }

    function put(uint256 v) external {
        if (v > 10) {
            total = v * 2;
            sink.note(v);
            sink.note(v);
            emit Big(v);
        } else {
            total = v;
            sink.note(v);
            emit Small(v);
        }
    }
}

contract Ledger {
    bool public ready;
    uint256 public at;

    function open() external {
        ready = true;
    }

    /// Works only after open(), and depends on the time.
    function use() external {
        require(ready, "not open");
        at = block.timestamp;
    }
}

contract Plain {
    uint256 private gap;
    uint256 public total;

    function put(uint256 v) external {
        total = v * 7;
    }
}
`
const TEST = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Test} from "forge-std/Test.sol";
import {Sink, Branch} from "../src/Branch.sol";

contract BranchTest is Test {
    function test_Put() public {
        Branch b = new Branch(new Sink());
        b.put(4);
        assertEq(b.total(), 4);
    }
}
`

async function setup({ project }) {
  const root = await project('starter')
  writeFileSync(`${root}/src/Branch.sol`, SOURCE)
  writeFileSync(`${root}/test/Branch.t.sol`, TEST)
  return root
}
const build = (inPage) => inPage(async () => { if (!(await window.studio.build())) throw new Error('build failed') })

async function transactions(studio) {
  const { page, inPage, app, open, node, rpc, shot } = studio
  await setup(studio)
  await build(inPage)
  await node()
  const h = await app(async (c, s) => {
    const sink = await c.deploy(s.shared.find('Sink'))
    const branch = await c.deploy(s.shared.find('Branch'), [sink.address])
    const small = await c.write(branch, 'put', [3n])
    const big = await c.write(branch, 'put', [50n])
    return { small: small.transactionHash, big: big.transactionHash, smallGas: Number(small.gasUsed), bigGas: Number(big.gasUsed), branch: branch.address }
  })
  const openTx = async (hash) => {
    const tx = await open('transaction')
    await inPage((x) => window.studio.openTx(x), hash)
    await tx.locator('.tx-head').getByTitle(hash).waitFor()
    return tx
  }
  const c = page.locator('[data-panel="compare"]')
  const summary = () => flat(c.locator('.cmp-summary'))
  const tab = (name) => c.getByRole('tab', { name: new RegExp(`^${name}`) }).click()
  const rows = async () => (await c.locator('.cmp-table tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
  const num = (n) => n.toLocaleString('en-US')

  // ---- two transactions
  await (await openTx(h.small)).getByRole('button', { name: 'Compare', exact: true }).click()
  await c.getByText('Choose what to compare with').waitFor()
  await c.getByLabel('Transaction hash for B').fill(h.big)
  await c.getByRole('button', { name: 'Open', exact: true }).click()
  await c.locator('.cmp-summary').waitFor()
  let text = await summary()
  assert.match(text, /Both succeeded/)
  // The first write of each slot costs more, so put(3), sent first, is the dearer one.
  assert.ok(h.smallGas > h.bigGas)
  assert.ok(text.includes(`Gas ${num(h.smallGas)} → ${num(h.bigGas)} (−${num(h.smallGas - h.bigGas)})`), text)
  assert.match(text, /Return data the same/)
  assert.match(text, /Paths split after step [\d,]+ of A, step [\d,]+ of B: JUMPI at pc \d+ in Branch/)
  assert.match(text, /First different value at/)
  await shot('compare-steps')
  step('two transactions: outcome, gas and the JUMPI where they part')

  // The split opens on the branch: the source shows it in both panes.
  await c.getByRole('button', { name: 'Go to the split' }).click()
  const lines = c.locator('.cmp-src .code-line.active')
  await until(async () => (await lines.count()) >= 2, 'source in both panes')
  assert.match(await flat(lines.first()), /v > 10/)
  await c.getByRole('button', { name: 'Step both forward' }).click()
  assert.match(await flat(c.locator('.cmp-row.on')), /−|\+/)
  await c.getByRole('button', { name: 'Next difference' }).click()
  step('the split is at the if, and both runs step together')

  await tab('Call frames')
  const frames = (await c.locator('button.cmp-frame').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
  assert.equal(frames.length, 3, frames.join('\n'))
  assert.match(frames[0], /Branch\.put\(3\) → Branch\.put\(50\)/)
  assert.match(frames[1], /Sink\.note\(3\) → Sink\.note\(50\)/)
  assert.match(frames[2], /Sink\.note\(50\) Only in B — [\d,]+/)
  await shot('compare-frames')
  step('call trees are aligned, with the extra call of B')

  await tab('Storage writes')
  let writes = await rows()
  // total: 3 and 100; seen: 3 after A, then 3 + 50 + 50.
  assert.ok(writes.some((r) => /Branch 0 total 3 100$/.test(r)), writes.join('\n'))
  assert.ok(writes.some((r) => /Sink 0 seen 3 103$/.test(r)), writes.join('\n'))
  assert.equal(writes.length, 2)
  await tab('Events')
  const events = await rows()
  assert.equal(events.length, 2, events.join('\n'))
  assert.match(events.join('\n'), /Only A Branch Small\(v: 3\)/)
  assert.match(events.join('\n'), /Only B Branch Big\(v: 50\)/)
  step('differing storage writes and events')

  // ---- a replay with nothing changed is the same execution
  await (await openTx(h.big)).getByRole('button', { name: 'Replay with changes' }).click()
  const dialog = page.getByRole('dialog', { name: 'Replay with changes' })
  await dialog.getByRole('button', { name: 'Compare step by step' }).click()
  await dialog.waitFor({ state: 'detached' })
  await until(async () => /Gas ([\d,]+) → \1 \(no change\)/.test(await summary()), 'an identical replay')
  text = await summary()
  assert.match(text, /Both run the same instructions.*Every instruction saw the same values/)
  assert.ok(text.includes(`Gas ${num(h.bigGas)} →`), text)
  step('replaying unchanged reproduces the transaction exactly')

  await (await openTx(h.small)).getByRole('button', { name: 'Replay with changes' }).click()
  await dialog.getByLabel('v (uint256)').fill('50')
  await dialog.getByRole('button', { name: 'Compare step by step' }).click()
  await until(async () => /Paths split/.test(await summary()), 'the changed replay')
  await tab('Storage writes')
  writes = await rows()
  assert.ok(writes.some((r) => /Branch 0 total 3 100$/.test(r)) && writes.some((r) => /Sink 0 seen 3 100$/.test(r)), writes.join('\n'))
  step('a transaction against its replay with another input')

  // ---- the original's place: second in its block, at a time that is not the present
  const used = await app(async (c, s) => {
    const l = await c.deploy(s.shared.find('Ledger'))
    const from = s.get().accounts[0]
    await c.rpc('evm_setAutomine', false)
    await c.rpc('eth_sendTransaction', { from, to: l.address, data: '0xfcfff16f', gas: '0x20000' })
    const hash = await c.rpc('eth_sendTransaction', { from, to: l.address, data: '0x4c97d71a', gas: '0x20000' })
    await c.rpc('evm_increaseTime', 5000)
    await c.rpc('evm_mine')
    await c.rpc('evm_setAutomine', true)
    await c.rpc('evm_increaseTime', 86400)
    await c.rpc('evm_mine')
    const r = await c.rpc('eth_getTransactionReceipt', hash)
    return { hash, status: r.status, index: r.transactionIndex, gas: Number(r.gasUsed) }
  })
  assert.deepEqual([used.status, used.index], ['0x1', '0x1'])
  const exact = async (what) => {
    await until(async () => (await summary()).includes(`Gas ${num(used.gas)} → ${num(used.gas)} (no change)`), what)
    assert.match(await summary(), /Both run the same instructions.*Every instruction saw the same values/)
    assert.equal(await c.getByText('cannot repeat the original').count(), 0)
  }
  await (await openTx(used.hash)).getByRole('button', { name: 'Replay with changes' }).click()
  await dialog.getByRole('button', { name: 'Simulate' }).click()
  await dialog.getByText('Simulated', { exact: true }).waitFor()
  assert.match(await flat(dialog.locator('.kv')), new RegExp(`Simulated.*Success.*${num(used.gas)} gas \\(0\\)`))
  await dialog.getByRole('button', { name: 'Compare step by step' }).click()
  await dialog.waitFor({ state: 'detached' })
  await exact('an identical replay in the same block')
  await c.getByRole('region', { name: 'Run B' }).getByRole('button', { name: 'Remove' }).click()
  await c.getByText(/Simulated in the original's place: block \d+, transaction 1/).waitFor()
  await c.getByRole('button', { name: 'Run as B' }).click()
  await exact('an identical re-run from the form')
  await c.getByRole('region', { name: 'Run B' }).getByRole('button', { name: 'Remove' }).click()
  await c.getByLabel('Code to run').selectOption({ label: 'Ledger · src/Branch.sol' })
  await c.getByRole('button', { name: 'Run with this code' }).click()
  await exact('an identical run with the same code put in place')
  step('a replay sees the transactions before it in the block, and the time of the block')

  await (await openTx(h.small)).getByRole('button', { name: 'Compare', exact: true }).click()
  await c.getByText('Choose what to compare with').waitFor()

  // ---- changed inputs from the form
  await c.getByLabel('Calldata').fill(`0x${'0'.repeat(8)}`)
  await c.getByRole('button', { name: 'Run as B' }).click()
  await until(async () => /A succeeded, B reverted/.test(await summary()), 'a reverting B')
  step('other calldata, which reverts')

  // ---- changed code
  await c.getByRole('region', { name: 'Run B' }).getByRole('button', { name: 'Remove' }).click()
  await c.getByLabel('Code to run').selectOption({ label: 'Plain · src/Branch.sol' })
  await c.getByRole('button', { name: 'Run with this code' }).click()
  await until(async () => /different bytecode/.test(await summary()), 'the changed code')
  assert.match(await flat(c.getByRole('region', { name: 'Run B' })), /with the code of Plain.*Succeeded/)
  await tab('Storage writes')
  writes = await rows()
  // Plain keeps total in slot 1 and stores 3 * 7 there; it never calls Sink.
  assert.ok(writes.some((r) => /Branch 1 total not written 21$/.test(r)), writes.join('\n'))
  assert.ok(writes.some((r) => /Branch 0 total 3 not written$/.test(r)), writes.join('\n'))
  assert.equal(writes.length, 3, writes.join('\n'))
  // Nothing was mined.
  assert.equal(BigInt(await rpc('rpc.call', { method: 'eth_getStorageAt', params: [h.branch, '0x0', 'latest'] })), 100n)
  await tab('Steps')
  await c.getByRole('button', { name: 'Go to the split' }).click()
  await shot('compare-code')
  step('the same call against other code, without mining')

  await page.setViewportSize({ width: 700, height: 900 })
  await shot('compare-narrow')
  assert.ok(await inPage(() => document.documentElement.scrollWidth <= 700), 'no horizontal page scroll')
  await c.locator('.cmp-steps').evaluate((e) => e.scrollTo(0, 10_000))
  await shot('compare-narrow-panes')
  await page.setViewportSize({ width: 1480, height: 920 })

  await inPage(() => window.studio.closeProject())
  await c.getByText('Nothing to compare yet').waitFor()
  step('the comparison goes with its project')
}

async function tests(studio) {
  const { page, inPage, open, shot } = studio
  const root = await setup(studio)
  const panel = await open('tests')
  await page.evaluate(async () => (await import('/src/panels/tests-state.ts')).run('Branch', { matchContract: '^BranchTest$' }))
  await panel.getByText('test_Put()').first().waitFor()
  await page.evaluate(async () => (await import('/src/panels/tests-state.ts')).useTests.setState({ selected: 'test/Branch.t.sol:BranchTest::test_Put()' }))
  await panel.getByRole('button', { name: 'Debug opcodes' }).click()
  const d = page.locator('[data-panel="debugger"]')
  await d.locator('.dbg-explain').waitFor()
  await d.getByRole('button', { name: 'Compare', exact: true }).click()

  const c = page.locator('[data-panel="compare"]')
  await c.getByText('The same test after an edit').waitFor()
  const file = `${root}/test/Branch.t.sol`
  writeFileSync(file, readFileSync(file, 'utf8').replace('b.put(4)', 'b.put(12)'))
  await c.getByRole('button', { name: 'Run again as B' }).click()
  await until(async () => /A succeeded, B reverted/.test(await flat(c.locator('.cmp-summary'))), 'the edited test', 60_000)
  const text = await flat(c.locator('.cmp-summary'))
  // put(12) stores 24, so assertEq(b.total(), 4) fails.
  assert.match(text, /24 != 4|reverted/)
  assert.match(text, /Paths split after/)
  await c.getByRole('tab', { name: /^Events/ }).click()
  // B emitted Big(12), but the failed assertion took it back.
  const events = await c.locator('.cmp-table tbody tr').allInnerTexts()
  assert.equal(events.length, 1, events.join('\n'))
  assert.match(events[0].replace(/\s+/g, ' '), /Only A .*Small\(v: 4\)/)
  await c.getByText('B reverted, so nothing it wrote or emitted survived.').waitFor()
  await c.getByRole('tab', { name: /^Call frames/ }).click()
  assert.match(await flat(c.locator('.cmp-frames-head + *')), /Only in B/)
  assert.equal(await inPage(() => window.studio.get().node.running), false, 'no node was needed')
  await shot('compare-test')
  step('a test before and after an edit, without a node')
}

async function long(studio) {
  const { page, inPage, node, open } = studio
  await node()
  await open('compare')
  // 8 instructions a turn: 112,000 and 128,000 steps.
  const loop = (turns) => `PUSH2 ${turns}\nloop:\nPUSH1 1\nSWAP1\nSUB\nDUP1\n@loop\nJUMPI\nSTOP`
  await inPage(async ([a, b]) => {
    const m = await import('/src/panels/cmp-state.ts')
    const { extras } = await import('/src/panels/dbg-load.ts')
    for (const asm of [a, b]) {
      const target = { kind: 'code', asm }
      extras.set(target, { gas: '0x2dc6c0' })
      m.addToCompare(target)
    }
  }, [loop(16000), loop(18000)])
  const c = page.locator('[data-panel="compare"]')
  await c.locator('.cmp-summary').waitFor({ timeout: 90_000 })
  const total = (await c.locator('.cmp-steps .mono.nowrap').innerText()).split('/')[1].trim()
  assert.ok(Number(total.replace(/,/g, '')) > 100_000, total)
  assert.match(await flat(c.locator('.cmp-summary')), /Paths split after/)
  const start = Date.now()
  await c.getByRole('button', { name: 'Go to the split' }).click()
  await c.getByRole('button', { name: 'Step both forward' }).click()
  assert.ok(Date.now() - start < 3000, 'stepping stays quick')
  step(`traces of more than 100,000 rows (${total})`)
}

const KEYS = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Keys {
    mapping(string => uint256) public byName;
    mapping(bytes => uint256) public byBlob;
    mapping(string => mapping(bytes => uint256)) public nested;
    mapping(string => string) public note;

    constructor() {
        byName["alice"] = 11;
        byName[""] = 12;
        byName[" spaced key, longer than thirty-two bytes"] = 13;
        byName["trailing "] = 14;
        byBlob[hex"deadbeef"] = 21;
        byBlob[""] = 22;
        nested["outer"][hex"0102"] = 31;
        note["long"] = "a value too long to sit in one slot of storage";
    }
}
`
const cast = (type, key, slot) => execFileSync('cast', ['index', type, key, String(slot)], { encoding: 'utf8' }).trim()

async function keys({ page, inPage, app, open, project, node, shot }) {
  const root = await project('starter')
  writeFileSync(`${root}/src/Keys.sol`, KEYS)
  await build(inPage)
  await node()
  await app(async (c, s) => void (await c.deploy(s.shared.find('Keys'))))
  await inPage(() => window.studio.set({ selectedContract: 'Keys' }))
  const sto = await open('storage')
  const section = sto.locator('section', { has: page.getByRole('heading', { name: 'Mapping lookup' }) })
  /** Looks `keys` up and checks the last slot against cast and the value against what the constructor stored. */
  const check = async (mapping, keys, slot, value) => {
    await section.getByLabel('Mapping').selectOption(mapping)
    for (const [i, [, key]] of keys.entries()) await section.getByLabel(new RegExp(`^${mapping} key${keys.length > 1 ? ` ${i + 1}` : ''} `)).fill(key)
    await section.getByRole('button', { name: 'Look up' }).click()
    let at = slot
    for (const [type, key] of keys) at = cast(type, key, at)
    await until(async () => (await section.locator('.sto-hops li').last().innerText()).includes(`= ${at}`), `${mapping} ${keys} at ${at}`)
    if (value !== undefined) await until(async () => new RegExp(`(^|\\D)${value}(\\D|$)`).test(await flat(section.locator('.sto-slots, .sto-bars').last())), `${mapping} ${keys} = ${value}`)
  }
  await check('byName', [['string', 'alice']], 0, 11)
  await check('byName', [['string', '']], 0, 12)
  await check('byName', [['string', ' spaced key, longer than thirty-two bytes']], 0, 13)
  // cast drops the trailing space, so here the contract is the judge.
  await section.getByLabel('Mapping').selectOption('byName')
  await section.getByLabel(/^byName key /).fill('trailing ')
  await section.getByRole('button', { name: 'Look up' }).click()
  await until(async () => /(^|\D)14(\D|$)/.test(await flat(section.locator('.sto-slots').last())), 'a key with a trailing space')
  await check('byBlob', [['bytes', '0xdeadbeef']], 1, 21)
  await check('byBlob', [['bytes', '0x']], 1, 22)
  await check('nested', [['string', 'outer'], ['bytes', '0x0102']], 2, 31)
  await check('note', [['string', 'long']], 3)
  await section.getByText('a value too long to sit in one slot of storage').waitFor()
  await shot('storage-keys')
  step('string and bytes keys, nested too, agree with cast and the contract')
}

await Promise.all([withStudio(transactions), withStudio(tests), withStudio(long), withStudio(keys)])
