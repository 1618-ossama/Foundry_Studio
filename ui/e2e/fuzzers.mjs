// Medusa and Echidna. The first part needs neither: the backend's answers are stood in for, and what the
// app writes from them is judged by the real forge. The last part runs the tools themselves, if they are
// installed (put them and crytic-compile on PATH).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { assert, flat, step, until, withStudio } from './harness.mjs'

const PROP = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Prop {
    uint256 public total;

    function add(uint256 a) public {
        total += a % 1000;
    }

    function check(uint256 a) public pure {
        assert(a != 42);
    }

    function property_small() public view returns (bool) {
        return total < 1500;
    }

    function echidna_fine() public pure returns (bool) {
        return true;
    }
}
`
// Its property is false only if every argument, the sender, the value, the time and the deployer arrived
// as the sequence below says. So the written test fails exactly when it repeats the sequence faithfully.
const KINDS = (time, block, deployedAt) => `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Kinds {
    struct Pair {
        uint128 a;
        string note;
    }

    address immutable deployer;
    bool seen;

    constructor() {
        deployer = msg.sender;
    }

    function take(int8 i, address who, bytes4 tag, bytes calldata data, string calldata text, uint256[] calldata xs, Pair calldata p) external payable {
        seen = i == -3 && who == 0x00a329c0648769A73afAc7F9381E08FB43dBEA72 && tag == 0x12345678
            && keccak256(data) == keccak256(hex"00ff") && keccak256(bytes(text)) == keccak256(bytes('a, "b"'))
            && xs.length == 2 && xs[1] == 9 && p.a == 5 && keccak256(bytes(p.note)) == keccak256("hi")
            && msg.sender == address(0x20000) && tx.origin == msg.sender && msg.value == 2 ether
            && block.timestamp == ${time} && block.number == ${block} && block.chainid == 1${deployedAt ? ` && address(this) == ${deployedAt}` : ''};
    }

    function property_not_arrived() public view returns (bool) {
        return !(seen && deployer == address(0x30000) && msg.sender == address(0x10000));
    }
}
`
const SENDER1 = '0x0000000000000000000000000000000000010000'
const SENDER2 = '0x0000000000000000000000000000000000020000'
const call = (fn, args, patch) => ({ function: fn, args, sender: SENDER1, value: '0', blocks: 0, time: 0, ...patch })
// 999 + 999 % 1000 = 1998, over 1500; one call alone is not.
const BROKEN = { name: 'property_small()', status: 'failed', reason: null, sequence: [call('add(uint256)', ['999'], { blocks: 3, time: 60 }), call('add(uint256)', ['999'], { sender: SENDER2 })] }
const FINE = { name: 'echidna_fine()', status: 'passed', reason: null, sequence: [] }
const UNJUDGED = { name: 'property_other()', status: 'error', reason: 'it reverted in the constructor', sequence: [] }
const TAKE = call('take(int8,address,bytes4,bytes,string,uint256[],(uint128,string))', ['-3', '0x00a329c0648769a73afac7f9381e08fb43dbea72', '0x12345678', 'hex"00ff"', '"a, \\"b\\""', '[7, 9]', '(5, "hi")'], { sender: SENDER2, value: '2000000000000000000', blocks: 4, time: 100 })
const result = (tests, patch) => ({ stopped: false, calls: 4321, seconds: 30, coverage: 88, corpus: 6, tests, functions: null, lcov: null, ...patch })
// Nobody opens it. The last statement has a line of its own, by which Echidna's coverage shows that no call got there.
const SHUT = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Shut {
    error Closed(uint256 until);

    bool open;
    uint256 public kept;

    function put(uint256 x) public {
        if (!open) revert Closed(7);
        kept = x;
    }

    function property_small() public view returns (bool) {
        return kept < 5;
    }
}
`

// Built apart: a plain forge build would replace the app's artifacts with ones it cannot list.
const forge = (root, path) => {
  const env = { ...process.env, FOUNDRY_OUT: `${root}/../judge/out`, FOUNDRY_CACHE_PATH: `${root}/../judge/cache` }
  const out = JSON.parse(execFileSync('forge', ['test', '--json', '--allow-failure', '--match-path', path], { cwd: root, env, stdio: ['ignore', 'pipe', 'ignore'] }))
  return Object.values(out).flatMap((s) => Object.entries(s.test_results)).map(([name, r]) => [name, r.status, r.reason])
}

async function stoodIn({ page, rpc, project, inPage, open, shot }) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const clipboard = () => inPage(() => navigator.clipboard.readText())
  // The progress event has to arrive over the app's own event stream, so keep hold of it.
  await page.addInitScript(() => {
    const Real = window.EventSource
    window.EventSource = class extends Real { constructor(url) { super(url); window.stream = this } }
  })
  await page.reload()
  await page.waitForSelector('.dock .panel')
  const emit = (topic, payload) => inPage(([topic, payload]) => window.stream.onmessage({ data: JSON.stringify({ topic, payload }) }), [topic, payload])

  let installed = false, answer, asked
  const cancelled = []
  const status = () => ['medusa', 'echidna', 'crytic-compile'].map((name) => ({ name, path: installed ? `/usr/bin/${name}` : null, version: installed ? `${name} 9.9` : null, install: `get-${name}` }))
  await page.route('**/rpc', async (route) => {
    const { method, params } = route.request().postDataJSON()
    if (method === 'fuzzers.status') return route.fulfill({ json: { ok: status() } })
    if (method === 'job.cancel' && params.id >= 9000) {
      cancelled.push(params.id)
      return route.fulfill({ json: { ok: null } })
    }
    if (method !== 'fuzzers.run') return route.continue()
    asked = params
    await route.fulfill({ json: { ok: await new Promise((r) => (answer = r)) } })
  })

  const p = await open('tests')
  const root = await project('starter')
  await p.getByRole('tab', { name: 'Medusa and Echidna' }).click()
  await p.getByText('get-medusa').waitFor()
  for (const name of ['get-echidna', 'get-crytic-compile']) await p.getByText(name).waitFor()
  await p.getByText('takes nothing and returns a bool').waitFor()
  assert.equal(await p.getByRole('button', { name: 'Run fuzzer' }).count(), 0)
  await shot('fuzzers-missing')
  installed = true
  await p.getByRole('button', { name: 'Look again' }).click()
  await p.getByRole('button', { name: 'Run fuzzer' }).waitFor()
  assert.equal(await p.getByText('get-medusa').count(), 0)
  step('without the programs: what they are and how to get them')

  // The starter has no property, so there is an example. It builds, and is then offered.
  await p.getByText('No contract with a property').waitFor()
  assert.ok(await p.getByRole('button', { name: 'Run fuzzer' }).isDisabled())
  await shot('fuzzers-no-property')
  await p.getByRole('button', { name: 'Copy example' }).click()
  writeFileSync(`${root}/test/Tally.sol`, await clipboard())
  await inPage(() => window.studio.build())
  await until(async () => (await p.getByRole('combobox', { name: /^Contract/ }).innerText()).includes('Tally · 1 property · test/Tally.sol'), 'the example in the list')
  step('with no property there is an example that builds')

  writeFileSync(`${root}/test/Prop.sol`, PROP)
  await inPage(() => window.studio.build())
  await p.getByRole('combobox', { name: /^Contract/ }).selectOption({ label: 'Prop · 2 properties · test/Prop.sol' })
  await p.getByLabel('Time limit (s)').fill('0')
  assert.ok(await p.getByRole('button', { name: 'Run fuzzer' }).isDisabled())
  await p.getByLabel('Time limit (s)').fill('30')
  await p.getByRole('button', { name: 'Run fuzzer' }).click()
  await p.getByRole('button', { name: 'Stop' }).waitFor()
  await until(() => answer, 'the request')
  assert.deepEqual(asked, { tool: 'medusa', contract: 'Prop', source: 'test/Prop.sol', mode: 'property', seconds: 30, workers: 4, sequence: 100, corpus: true })
  await emit('fuzzer:progress', { seconds: 1, calls: 100, coverage: 40, corpus: 2, failed: 0 })
  await emit('fuzzer:progress', { seconds: 2, calls: 2345, coverage: 77, corpus: 5, failed: 1 })
  await until(async () => (await flat(p.locator('.stats'))).includes('Calls | 2,345 | Coverage points | 77 | Corpus entries | 5 | Broken | 1'), 'the latest figures')
  assert.equal(await p.locator('.fz-chart').count(), 2)
  assert.ok(await p.getByRole('button', { name: 'Run tests' }).isDisabled())
  await p.getByRole('tab', { name: 'Campaigns' }).click()
  assert.ok(await p.getByRole('button', { name: 'Run campaign' }).isDisabled())
  await p.getByRole('tab', { name: 'Medusa and Echidna' }).click()
  await shot('fuzzers-running')
  step('progress is shown, and no other test run starts meanwhile')

  // Slither, started in Security meanwhile, builds in a folder of its own as well.
  const apart = ['FOUNDRY_OUT', 'FOUNDRY_BUILD_INFO_PATH']
  for (const [id, tool, set] of [[9001, 'medusa', []], [9003, 'forge', apart], [9004, 'slither', ['PATH', ...apart]]]) await emit('job:start', { id, tool, args: [], set })
  await p.getByRole('button', { name: 'Stop' }).click()
  await until(() => cancelled.includes(9001) && cancelled.includes(9003), 'the fuzzer and its build to be cancelled')
  await new Promise((r) => setTimeout(r, 300))
  assert.ok(!cancelled.includes(9004), 'what does not belong to the run goes on')
  for (const id of [9001, 9003, 9004]) await emit('job:exit', { id, code: -1, cancelled: true, ms: 1 })
  answer(result([BROKEN, FINE, UNJUDGED], { stopped: true }))
  await p.getByText('Medusa on Prop: stopped early after 30 s.').waitFor()
  assert.ok(await p.getByRole('button', { name: 'Run tests' }).isEnabled())
  const items = p.locator('.fz-tests > li')
  assert.deepEqual(await p.locator('.fz-tests .badge').allInnerTexts(), ['Broken', 'Not judged', 'Not broken in 4,321 calls'])
  assert.match(await flat(items.nth(1)), /it reverted in the constructor/)
  const sequence = await flat(items.nth(0).locator('.tests-steps'))
  assert.match(sequence, /add\(999\).*Sender 1.*after 60 s and 3 blocks.*add\(999\).*Sender 2/)
  await p.getByText('Not broken is not proven').waitFor()
  await shot('fuzzers-results')
  step('stopping cancels the fuzzer, and each property is held, broken or not judged')

  // What the app writes is judged by forge: the sequence breaks the property, and half of it does not.
  await items.nth(0).getByRole('button', { name: 'Copy as Foundry test' }).click()
  const code = await clipboard()
  writeFileSync(`${root}/test/Seq.t.sol`, code)
  assert.deepEqual(forge(root, 'test/Seq.t.sol'), [['test_medusa_property_small()', 'Failure', 'property_small() is false']])
  writeFileSync(`${root}/test/Seq.t.sol`, code.replace(/\/\/ 2\. [\s\S]*?\(ok,\) = .*\n/, ''))
  assert.deepEqual(forge(root, 'test/Seq.t.sol'), [['test_medusa_property_small()', 'Success', null]])
  rmSync(`${root}/test/Seq.t.sol`)
  step('the copied Foundry test fails in the property')

  await items.nth(0).getByRole('button', { name: 'Debug opcodes' }).click()
  const d = page.locator('[data-panel="debugger"]')
  await d.getByRole('tab', { name: /Call frames/ }).click({ timeout: 60_000 })
  await until(async () => (await flat(d.locator('.dbg-frames'))).match(/\.add\(/g)?.length === 2, 'both calls in the debugger', 30_000)
  await until(() => !existsSync(`${root}/test/StudioReplay.t.sol`), 'the temporary test to be gone', 30_000)
  // The second add() breaks the property, which is only asked afterwards.
  const line = async () => `${await flat(d.locator('.dbg-source-head'))} ${(await d.locator('.code-line.active').allInnerTexts()).join(' ')}`
  const at = (text) => until(async () => (await line()).includes(text), `the debugger to be at ${text}`)
  await at('total += a % 1000;')
  assert.match(await line(), /^Prop · test\/Prop\.sol:/)
  assert.match(await flat(d.locator('.dbg-frames li').last()), /property_small/)
  assert.match(await flat(d.locator('.dbg-frames button.current')), /Prop\.add\(999\)/)
  assert.equal(await d.locator('.dbg-frames li').evaluateAll((l) => l.findIndex((x) => x.querySelector('.current')) - l.findIndex((x) => /\.add\(/.test(x.innerText))), 1, 'the second of the two')
  await shot('fuzzers-debug')
  await d.getByRole('button', { name: 'Go to failure' }).click()
  await at('return total < 1500;')
  step('the sequence opens in the debugger, in the contract, at the call that broke the property')

  // Too many steps to record memory: what was called is known all the same.
  await inPage(async (sequence) => {
    const { replayOf, targetId } = await import('/src/panels/tests-fuzzers-model.ts')
    const contract = window.studio.get().contracts.find((c) => c.name === 'Prop')
    const { path, code, test } = replayOf({ tool: 'medusa', mode: 'property', contract, testDir: 'test' }, { name: 'property_small()', status: 'failed', reason: null, sequence })
    window.studio.debug({ kind: 'test', name: 'a long sequence', labels: {}, open: { contract: targetId(contract), skip: 1 }, opts: { matchPath: path, matchContract: '^StudioReplay$', matchTest: `^${test}\\(`, replay: { path, code } } })
  }, Array.from({ length: 150 }, (_, i) => call('add(uint256)', [String(100 + i)])))
  await until(async () => /a long sequence.*Too large to record memory/s.test(await flat(d.locator('.dbg-summary'))), 'a run without memory', 60_000)
  await at('total += a % 1000;')
  assert.match(await flat(d.locator('.dbg-frames button.current')), /Prop\.add\(249\)/)
  assert.equal((await flat(d.locator('.dbg-frames'))).match(/Prop\.add\([12]\d\d\)/g).length, 150)
  step('calls have their names and arguments also without memory')

  await open('tests')
  await p.getByRole('button', { name: 'Save…' }).click()
  await until(() => existsSync(`${root}/reports`) && readdirSync(`${root}/reports`).length, 'the report')
  const report = JSON.parse(readFileSync(`${root}/reports/${readdirSync(`${root}/reports`)[0]}`, 'utf8'))
  assert.equal(report.format, 'foundry-studio/fuzzer')
  assert.equal(report.settings.contract, 'Prop')
  assert.deepEqual(report.tests.map((t) => t.verdict), ['Broken', 'Not broken in 4,321 calls', 'Not judged'])
  await items.nth(0).getByRole('button', { name: 'Add to audit' }).click()
  const audit = page.locator('[data-panel="audit"]')
  await until(async () => (await audit.innerText()).includes('Prop.property_small() is broken'), 'the finding')
  step('results are saved, and a broken property becomes a finding')

  // The finding brings its proof: the sequence as a test of the audit, which the real forge runs.
  const issues = () => JSON.parse(readFileSync(`${root}/audit/audit.json`, 'utf8')).issues
  await until(() => issues()[0].proof, 'the proof')
  assert.deepEqual(issues()[0].proof, { path: 'test/audit/F01.t.sol', contract: 'F01Proof', test: 'test_F01', shows: 'fails' })
  assert.match(readFileSync(`${root}/test/audit/F01.t.sol`, 'utf8'), /contract F01Proof is Test \{\n    function test_F01\(\)/)
  await audit.getByRole('button', { name: 'Run proof' }).click()
  await audit.getByText('Flaw reproduced').waitFor({ timeout: 60_000 })
  assert.match(await flat(audit), /property_small\(\) is false/)
  await shot('fuzzers-proof')
  step('a broken property comes to the audit with a proof, and the proof shows the flaw')

  await open('tests')
  await page.setViewportSize({ width: 700, height: 920 })
  // The charts are drawn anew a moment after the window has its new size.
  await until(() => p.locator('.fz').evaluate((e) => e.clientWidth < 700 && e.scrollWidth <= e.clientWidth), 'everything to fit 700 px')
  await p.locator('.fz').evaluate((e) => e.scrollTo(0, 0))
  await shot('fuzzers-narrow')
  await items.nth(0).scrollIntoViewIfNeeded()
  await shot('fuzzers-narrow-results')
  await page.setViewportSize({ width: 1480, height: 920 })

  // Every kind of argument, sender, value and time, for both tools. Echidna starts elsewhere in time, and
  // puts the contract at an address of its own.
  for (const [tool, label, time, block, at] of [['medusa', 'Medusa', 101, 5, ''], ['echidna', 'Echidna', 1524786092, 4370004, '0x00a329c0648769A73afAc7F9381E08FB43dBEA72']]) {
    writeFileSync(`${root}/test/Kinds.sol`, KINDS(time, block, at))
    await inPage(() => window.studio.build())
    await p.getByLabel('Fuzzer').selectOption(tool)
    await p.getByRole('combobox', { name: /^Contract/ }).selectOption({ label: 'Kinds · 1 property · test/Kinds.sol' })
    answer = undefined
    await p.getByRole('button', { name: 'Run fuzzer' }).click()
    await until(() => answer, 'the request')
    answer(result([{ name: 'property_not_arrived()', status: 'failed', reason: null, sequence: [TAKE] }]))
    await p.getByText(new RegExp(`${label} on Kinds: finished`)).waitFor()
    assert.match(await flat(p.locator('.tests-steps')), /2 ETH/)
    await p.getByRole('button', { name: 'Copy as Foundry test' }).click()
    writeFileSync(`${root}/test/Seq.t.sol`, await clipboard())
    assert.deepEqual(forge(root, 'test/Seq.t.sol'), [[`test_${tool}_property_not_arrived()`, 'Failure', 'property_not_arrived() is false']])
    rmSync(`${root}/test/Seq.t.sol`)
  }
  step('arguments, sender, value and time arrive as in either tool')

  await p.getByLabel('Fuzzer').selectOption('medusa')
  await p.getByLabel('A failure is').selectOption('assertion')
  await p.getByRole('combobox', { name: /^Contract/ }).selectOption({ label: 'Prop · test/Prop.sol' })
  answer = undefined
  await p.getByRole('button', { name: 'Run fuzzer' }).click()
  await until(() => answer, 'the request')
  assert.equal(asked.mode, 'assertion')
  answer(result([{ name: 'check(uint256)', status: 'failed', reason: null, sequence: [call('add(uint256)', ['1']), call('check(uint256)', ['42'])] }]))
  await p.getByText('Functions checked for assertions').waitFor()
  // A file that is in the way stays as it is, and the finding says that it has no proof.
  writeFileSync(`${root}/test/audit/F02.t.sol`, '// mine\n')
  await p.getByRole('button', { name: 'Add to audit' }).click()
  await until(() => issues()[1]?.description.includes('test/audit/F02.t.sol exists already'), 'the finding without a proof')
  assert.equal(issues()[1].proof, undefined)
  assert.equal(readFileSync(`${root}/test/audit/F02.t.sol`, 'utf8'), '// mine\n')
  await open('tests')
  await p.getByRole('button', { name: 'Copy as Foundry test' }).click()
  writeFileSync(`${root}/test/Seq.t.sol`, await clipboard())
  const [[, verdict, reason]] = forge(root, 'test/Seq.t.sol')
  assert.equal(verdict, 'Failure')
  assert.match(reason, /assert/i)
  rmSync(`${root}/test/Seq.t.sol`)
  await p.locator('.fz-tests').getByRole('button', { name: 'Debug opcodes' }).click()
  await until(async () => (await flat(d.locator('.dbg-summary'))).includes('Prop.check(uint256)'), 'the assertion in the debugger', 60_000)
  await at('assert(a != 42);')
  await open('tests')
  step('a failed assertion fails the written test the same way, and is shown where it is')

  // Nothing was broken, as no call did anything.
  await p.getByLabel('A failure is').selectOption('property')
  await p.getByRole('combobox', { name: /^Contract/ }).selectOption({ label: 'Prop · 2 properties · test/Prop.sol' })
  answer = undefined
  await p.getByRole('button', { name: 'Run fuzzer' }).click()
  await until(() => answer, 'the request')
  const held = [{ ...BROKEN, status: 'passed', sequence: [] }, FINE]
  answer(result(held, { functions: [{ name: 'add(uint256)', calls: 4000, reverts: 4000, reason: 'Closed' }, { name: 'check(uint256)', calls: 321, reverts: 321, reason: null }] }))
  const note = p.locator('.fz .note')
  await note.waitFor()
  assert.deepEqual(await p.locator('.fz-tests .badge').allInnerTexts(), ['Tested nothing', 'Tested nothing'])
  assert.match(await flat(note), /^Each of the 4,321 calls reverted, so nothing was tested\. \| add\(uint256\): all 4,000 calls reverted, most with Closed \| check\(uint256\): all 321 calls reverted, most without a reason \| /)
  assert.equal(await p.getByText('Not broken is not proven').count(), 0)
  await shot('fuzzers-nothing')
  const reports = () => readdirSync(`${root}/reports`)
  const older = reports()
  await p.getByRole('button', { name: 'Save…' }).click()
  await until(() => reports().length > older.length, 'the second report')
  const empty = JSON.parse(readFileSync(`${root}/reports/${reports().find((f) => !older.includes(f))}`, 'utf8'))
  assert.deepEqual([empty.tests.map((t) => t.verdict), empty.functions[0].reverts], [['Tested nothing', 'Tested nothing'], 4000])
  step('a run in which every call reverted has tested nothing, and says with what they did')

  answer = undefined
  await p.getByRole('button', { name: 'Run fuzzer' }).click()
  await until(() => answer, 'the request')
  await emit('job:start', { id: 9002, tool: 'medusa', args: [], set: [] })
  // Another tab, and back: the run goes on.
  await p.getByRole('tab', { name: 'Results', exact: true }).click()
  await p.getByRole('tab', { name: 'Medusa and Echidna' }).click()
  await p.getByRole('button', { name: 'Stop' }).waitFor()
  assert.ok(!cancelled.includes(9002))
  await inPage(async (parent) => {
    const { call } = await import('/src/backend.ts')
    await window.studio.adoptProject(await call('project.create', { sample: 'evm-lab', parent, name: 'other' }))
  }, root.slice(0, root.lastIndexOf('/')))
  await until(() => cancelled.includes(9002), 'the run of the project that was left to be cancelled')
  await emit('job:exit', { id: 9002, code: -1, cancelled: true, ms: 1 })
  answer(result([BROKEN]))
  await until(async () => (await p.getByRole('button', { name: 'Run tests' }).isEnabled()), 'tests to be possible again')
  assert.equal(await p.locator('.fz-tests > li').count(), 0, 'nothing of the other project is shown')
  step('a run goes on across tabs, and ends with the project')
}

const real = (tool, label) => async ({ rpc, project, inPage, open, shot }) => {
  const tools = await rpc('fuzzers.status')
  for (const name of ['crytic-compile', tool]) if (!tools.some((t) => t.name === name && t.version)) return console.log(`SKIPPED: ${name} is not installed`)
  const p = await open('tests')
  const root = await project('starter')
  mkdirSync(`${root}/test`, { recursive: true })
  writeFileSync(`${root}/test/Prop.sol`, PROP)
  writeFileSync(`${root}/test/Shut.sol`, SHUT)
  // The example of the user guide, as it is printed there.
  const example = /```solidity\n(contract TallyProperties[\s\S]*?)```/.exec(readFileSync(new URL('../../docs/guide.md', import.meta.url), 'utf8'))[1]
  const head = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
  writeFileSync(`${root}/src/Tally.sol`, `${head}contract Tally { uint256 public total; function add(uint8 amount) external { total += amount; } }\n`)
  writeFileSync(`${root}/test/TallyProperties.sol`, `${head}import {Tally} from "../src/Tally.sol";\n${example}`)
  await inPage(() => window.studio.build())
  await p.getByRole('tab', { name: 'Medusa and Echidna' }).click()
  const probe = await rpc('fuzzers.run', { tool, contract: 'Prop', source: 'test/Prop.sol', mode: 'property', seconds: 5, workers: 1, sequence: 20, corpus: false }).then(() => '', (e) => e.message)
  if (/cannot be run yet/.test(probe)) return console.log(`SKIPPED: ${tool} cannot be run yet`)
  assert.equal(probe, '')
  await p.getByLabel('Fuzzer').selectOption(tool)
  await p.getByRole('combobox', { name: /^Contract/ }).selectOption({ label: 'Prop · 2 properties · test/Prop.sol' })
  await p.getByLabel('Time limit (s)').fill('10')
  await p.getByRole('button', { name: 'Run fuzzer' }).click()
  await p.getByText(new RegExp(`${label} on Prop: finished`)).waitFor({ timeout: 120_000 })
  const broken = p.locator('.fz-tests > li', { hasText: 'property_small' })
  assert.equal(await broken.locator('.badge').innerText(), 'Broken')
  await broken.getByRole('button', { name: 'Show code' }).click()
  writeFileSync(`${root}/test/Seq.t.sol`, await broken.locator('.tests-code').innerText())
  assert.deepEqual(forge(root, 'test/Seq.t.sol'), [[`test_${tool}_property_small()`, 'Failure', 'property_small() is false']])
  rmSync(`${root}/test/Seq.t.sol`)
  await shot(`fuzzers-real-${tool}`)
  step(`${label} breaks the property, and its sequence fails as a Foundry test`)

  await p.getByRole('combobox', { name: /^Contract/ }).selectOption({ label: 'TallyProperties · 1 property · test/TallyProperties.sol' })
  await p.getByRole('button', { name: 'Run fuzzer' }).click()
  await p.getByText(new RegExp(`${label} on TallyProperties: finished`)).waitFor({ timeout: 120_000 })
  const small = p.locator('.fz-tests > li', { hasText: 'property_total_stays_small' })
  assert.equal(await small.locator('.badge').innerText(), 'Broken')
  await small.getByRole('button', { name: 'Show code' }).click()
  writeFileSync(`${root}/test/Seq.t.sol`, await small.locator('.tests-code').innerText())
  assert.deepEqual(forge(root, 'test/Seq.t.sol'), [[`test_${tool}_property_total_stays_small()`, 'Failure', 'property_total_stays_small() is false']])
  rmSync(`${root}/test/Seq.t.sol`)
  step(`${label} on the example of the guide, which creates the contract it tests`)

  await p.getByRole('combobox', { name: /^Contract/ }).selectOption({ label: 'Shut · 1 property · test/Shut.sol' })
  await p.getByLabel('Time limit (s)').fill('5')
  await p.getByRole('button', { name: 'Run fuzzer' }).click()
  await p.getByText(new RegExp(`${label} on Shut: finished`)).waitFor({ timeout: 120_000 })
  const [badge, said] = [await p.locator('.fz-tests .badge').innerText(), await flat(p.locator('.fz .note'))]
  if (tool === 'medusa') {
    assert.equal(badge, 'Tested nothing')
    assert.match(said, /^Each of the [\d,]+ calls reverted, so nothing was tested\. \| put\(uint256\): all [\d,]+ calls reverted, most with Closed/)
  } else {
    // It does not say how calls ended, so this is as much as can be said.
    assert.equal(badge, 'Probably tested nothing')
    assert.match(said, /^By Echidna’s coverage, no call got to the last statement of put\(uint256\), so what it does was probably not tested\./)
  }
  await shot(`fuzzers-real-nothing-${tool}`)
  // Asserts are looked for in a contract that has properties, too.
  await p.getByLabel('A failure is').selectOption('assertion')
  await p.getByRole('combobox', { name: /^Contract/ }).selectOption({ label: 'Prop · test/Prop.sol' })
  await p.getByRole('button', { name: 'Run fuzzer' }).click()
  await p.getByText(new RegExp(`${label} on Prop: finished`)).waitFor({ timeout: 120_000 })
  await p.getByText('Functions checked for assertions').waitFor()
  assert.equal(await p.locator('.fz-tests > li', { hasText: 'property_small' }).count(), 0)
  assert.match(await flat(p.locator('.fz-tests')), /check\(uint256\)[^]*add\(uint256\)|add\(uint256\)[^]*check\(uint256\)/)
  await p.getByLabel('A failure is').selectOption('property')
  step(`${label} says what it did not test, and looks for failed asserts beside properties`)
}

await Promise.all([withStudio(stoodIn), withStudio(real('medusa', 'Medusa')), withStudio(real('echidna', 'Echidna'))])
