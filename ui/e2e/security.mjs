// Lint findings and the exploit demonstrations. Expected amounts are worked out in the comments.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { assert, flat, step, until, withStudio } from './harness.mjs'

async function findings({ page, open, project }) {
  const p = await open('security')
  await p.getByText('No project open').waitFor()
  const root = await project('security-lab')
  await p.getByRole('button', { name: 'Scan', exact: true }).click()
  const stat = async (label) => Number(await p.locator('.stat', { hasText: label }).locator('strong').innerText())
  await p.locator('.sec-find').first().waitFor()
  // Two ways of sending ether unsafely; tx.origin and two early divisions; two unchecked addresses.
  assert.deepEqual([await stat('High'), await stat('Medium'), await stat('Low')], [2, 3, 2])
  await p.locator('.sec-find', { hasText: 'reentrancy-eth' }).click()
  await until(async () => (await flat(p.locator('.sec-source .code-line.active'))).includes('msg.sender.call{value: amount}'), 'the flawed line')
  await p.getByText('Why it matters.').waitFor()
  await p.getByText('getfoundry.sh/forge/linting/reentrancy-eth').waitFor()
  const size = page.viewportSize()
  await page.setViewportSize({ width: 760, height: 900 })
  await until(async () => { const b = await p.getByRole('button', { name: 'Open in editor' }).boundingBox(); return b.x + b.width <= 760 }, 'the buttons to fit a narrow window')
  await page.setViewportSize(size)
  await p.getByRole('button', { name: 'Open in editor' }).click()
  await page.locator('[data-panel="editor"] .edt-tab.on', { hasText: 'Reentrancy.sol' }).waitFor()
  await open('security')
  await p.getByRole('tab', { name: /Style, gas and size/ }).click()
  await p.locator('.sec-find', { hasText: 'custom-errors' }).first().waitFor()
  await p.getByRole('tab', { name: /^Risks/ }).click()
  await p.locator('.sec-find', { hasText: 'tx-origin' }).click()
  await p.getByRole('button', { name: 'See it exploited' }).click()
  await p.locator('[data-demo="origin"]').waitFor()
  await p.getByRole('tab', { name: 'Findings' }).click()
  step('findings by severity, explained, with source')

  const file = `${root}/src/Reentrancy.sol`, original = readFileSync(file, 'utf8')
  writeFileSync(file, 'contract { nope')
  await p.getByRole('button', { name: 'Scan again' }).click()
  await p.getByText('Nothing was scanned: the project does not compile').waitFor()
  assert.equal(await p.locator('.sec-find').count(), 0, 'a syntax error is not a vulnerability')
  writeFileSync(file, original)
  await p.getByRole('button', { name: 'Scan', exact: true }).click()
  await p.locator('.sec-find').first().waitFor()
  step('a project that does not compile is not reported as vulnerable')
}

const POOL = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Errors} from "./errors/Errors.sol";
interface IOracle { function price() external view returns (uint256); }
contract Pool {
    mapping(address => mapping(address => bool)) public isAuthorized;
    mapping(address => uint256) public debt;
    IOracle public oracle;
    function _may(address onBehalf) internal view returns (bool) { return msg.sender == onBehalf || isAuthorized[onBehalf][msg.sender]; }
    function borrow(address onBehalf, uint256 amount) external {
        require(_may(onBehalf), Errors.no());
        debt[onBehalf] += amount * oracle.price();
    }
}
`
const ERRORS = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\nlibrary Errors { function no() internal pure returns (string memory) { return "no"; } }\n'

/** A project that hides things, guards them through helpers, and has namesakes, compiled twice. */
async function reviewed({ page, open, project, inPage, shot }) {
  const root = await project('security-lab')
  const write = (path, text) => { mkdirSync(dirname(`${root}/${path}`), { recursive: true }); writeFileSync(`${root}/${path}`, text) }
  write('src/Pool.sol', POOL)
  write('src/errors/Errors.sol', ERRORS)
  write('src/old/errors/Errors.sol', ERRORS)
  write('src/old/Old.sol', POOL.replace('contract Pool', 'contract Old').replace('./errors', '../errors'))
  const origin = readFileSync(`${root}/src/TxOrigin.sol`, 'utf8').split('\n'), at = origin.findIndex((l) => l.includes('tx.origin == owner'))
  write('src/TxOrigin.sol', [...origin.slice(0, at), '        // forge-lint: disable-next-line(tx-origin)', ...origin.slice(at)].join('\n'))
  write('foundry.toml', `${readFileSync(`${root}/foundry.toml`, 'utf8').replace('[profile.default]', '[profile.default]\nevm_version = "cancun"\nadditional_compiler_profiles = [{ name = "before", evm_version = "paris" }]\ncompilation_restrictions = [{ paths = "src/old/Old.sol", evm_version = "paris" }]')}\n[lint]\nexclude_lints = ["reentrancy-eth", "arbitrary-send-eth"]\n`)
  await inPage(() => window.studio.build())
  const listed = await inPage(() => window.studio.get().contracts.map((c) => `${c.source}:${c.name}`))
  assert.deepEqual(listed.filter((c, i) => listed.indexOf(c) !== i), [], 'each contract once')
  assert.ok(await inPage(() => window.studio.get().others.some((c) => c.name === 'Errors')), 'and what else it was compiled to')

  const p = await open('security')
  await p.getByRole('button', { name: 'Scan', exact: true }).click()
  await p.locator('.sec-find').first().waitFor()
  const stat = async (label) => Number(await p.locator('.stat', { hasText: label }).locator('strong').innerText())
  assert.deepEqual([await stat('High'), await stat('Medium')], [0, 2], 'the project hides both high ones and a medium one')
  await p.getByText(/The project keeps scanners from reporting 3 risks, by its settings/).waitFor()
  await shot('security-silenced')
  await p.getByRole('button', { name: 'Show', exact: true }).click()
  const hidden = () => p.locator('.sec-find')
  assert.equal(await hidden().count(), 3)
  await hidden().filter({ hasText: 'tx-origin' }).click()
  await until(async () => (await flat(p.locator('.sec-source .code-line.active'))).includes('tx.origin == owner'), 'the line behind the comment')
  await p.locator('.sec-detail').getByText('silenced by the project').waitFor()
  await p.getByRole('button', { name: 'Not a flaw', exact: true }).click()
  await until(async () => (await hidden().count()) === 2, 'the other two')
  step('what a project silences is shown apart, and can be decided on')

  const a = await open('audit')
  await until(async () => (await a.getByRole('tab', { name: /^Scope/ }).count()) > 0, 'the audit')
  await a.getByRole('tab', { name: /^Scope/ }).click()
  const gather = a.getByRole('button', { name: 'Gather evidence' }).first()
  if (!(await a.locator('.aud-table tbody tr').count())) await gather.click()
  await until(async () => (await a.locator('.aud-table tbody tr').count()) > 0, 'the contracts', 60_000)
  const files = await a.locator('.aud-table tbody tr', { hasText: 'Errors' }).locator('.aud-link').allInnerTexts()
  assert.deepEqual(files.sort(), ['old/errors/Errors.sol:3', 'src/errors/Errors.sol:3'])
  await a.getByRole('button', { name: 'Select all' }).click()
  await a.getByRole('tab', { name: 'Attack surface' }).click()
  const borrow = a.locator('[data-entry="Pool.borrow(address,uint256)"]')
  const said = await flat(borrow)
  assert.match(said, /Anyone, for themselves.*Checks \| _may\(onBehalf\) which asks msg\.sender == onBehalf \|\| isAuthorized\[onBehalf\]\[msg\.sender\].*Writes \| debt.*Relies on \| oracle\.price line 12/)
  await shot('audit-helpers')
  await a.getByRole('tab', { name: /^Findings/ }).click()
  await a.getByRole('button', { name: '2 risks silenced by the project' }).waitFor()
  await a.getByRole('tab', { name: 'Report' }).click()
  await a.getByText('The project keeps scanners from reporting 2 risks in scope').waitFor()
  await a.locator('.aud-preview').getByText(/forge lint, for known patterns\. The project keeps it from reporting 3 things in scope/).waitFor()
  step('helpers, oracles and namesakes in the audit, and the report says what was silenced')
}

async function demonstrations({ page, rpc, open, node, shot, inPage }) {
  const p = await open('security')
  await p.getByRole('tab', { name: 'Exploit demonstrations' }).click()
  const demo = (id) => p.locator(`[data-demo="${id}"]`)
  const run = async (id, inputs) => {
    for (const [label, value] of Object.entries(inputs)) await demo(id).getByRole('slider', { name: label }).fill(String(value))
    await demo(id).getByRole('button', { name: 'Run the attack' }).click()
    await until(async () => (await demo(id).getByRole('button', { name: 'Open transaction' }).count()) === 2, `${id} to finish`)
    return Promise.all([0, 1].map((i) => flat(demo(id).locator('.sec-side').nth(i))))
  }
  // The highlighted line in each snippet has to be the one that decides.
  const lines = await p.locator('.sec-snippet .code-line.active').allInnerTexts()
  const expected = ['msg.sender.call{value: amount}', 'balanceOf[msg.sender] = 0;', 'tx.origin == owner', 'msg.sender == owner', 'pool.price()) / 1e18', 'revert PriceDeviation']
  assert.equal(lines.length, expected.length)
  expected.forEach((text, i) => assert.ok(lines[i].includes(text), `${lines[i]} should show ${text}`))

  // 10 ETH and a stake of 3 make 13 in the bank: it pays 3 four times and is left with 1.
  let [flawed, fixed] = await run('reentrancy', { 'Bob’s deposit': 10, 'Attacker’s stake': 3 })
  assert.match(flawed, /Exploited.*Bank holds\s+10 ETH\s+1 ETH.*Bank owes Bob\s+10 ETH\s+10 ETH.*contract holds\s+0 ETH\s+12 ETH/s)
  assert.match(fixed, /Held.*Bank holds\s+10 ETH\s+10 ETH.*contract holds\s+0 ETH\s+3 ETH/s)
  // Forty payments deep.
  ;[flawed] = await run('reentrancy', { 'Bob’s deposit': 40, 'Attacker’s stake': 1 })
  assert.match(flawed, /re-entering 40 times.*Bank holds\s+40 ETH\s+0 ETH.*contract holds\s+0 ETH\s+41 ETH/s)
  await shot('security-reentrancy')
  // 1 + 10 pays 10 and leaves 1, which cannot pay 10 again.
  ;[flawed, fixed] = await run('reentrancy', { 'Bob’s deposit': 1, 'Attacker’s stake': 10 })
  for (const side of [flawed, fixed]) assert.match(side, /Held.*did not re-enter: the 1 ETH left.*Bank holds\s+1 ETH\s+1 ETH/s)
  step('reentrancy drains the flawed bank, not the fixed one')

  ;[flawed, fixed] = await run('origin', { 'Wallet balance': 7 })
  assert.match(flawed, /Exploited.*Wallet holds\s+7 ETH\s+0 ETH.*Carol has gained\s+0 ETH\s+7 ETH/s)
  assert.match(fixed, /Held.*reverted.*Wallet holds\s+7 ETH\s+7 ETH.*Carol has gained\s+0 ETH\s+0 ETH/s)
  await demo('origin').locator('.sec-side').nth(1).getByRole('button', { name: 'Open transaction' }).click()
  await page.locator('[data-panel="transaction"]').getByText('Revert reason: not owner').waitFor()
  await open('security')
  step('phishing through tx.origin works once, and reverts on the fix')

  // Buying for x moves the price by (1 + x / 200,000)²: ×4 for 200,000 USD. 75% of 2,000 is 1,500.
  ;[flawed, fixed] = await run('oracle', { 'Attacker buys ETH for': 200 })
  assert.match(flawed, /Exploited.*2,000 USD\s+8,000 USD.*1,500 USD\s+6,000 USD/s)
  assert.match(fixed, /Held.*refuses.*1,500 USD\s+refused/s)
  // 2,000 USD: (1.01)² is 2.01%, inside the 5% the guarded lender allows.
  ;[flawed, fixed] = await run('oracle', { 'Attacker buys ETH for': 2 })
  assert.match(flawed, /Held.*2\.01%.*2,000 USD\s+2,040\.2 USD/s)
  assert.match(fixed, /Held.*within the 5%.*1,500 USD\s+1,530\.15 USD/s)
  await shot('security-oracle')
  step('a spot price can be moved; the guard notices only what matters')

  await rpc('anvil.stop')
  await until(async () => (await p.getByRole('button', { name: 'Open transaction' }).count()) === 0, 'results of the stopped node to go')
  await node()
  step('results go with the node they ran on')

  // Not on somebody else's node, and not without automine.
  await rpc('rpc.call', { method: 'evm_setAutomine', params: [false] })
  await demo('origin').getByRole('button', { name: 'Run the attack' }).click()
  await demo('origin').getByText('Switch Mining to "Automine"').waitFor()
  await rpc('rpc.call', { method: 'evm_setAutomine', params: [true] })
  await inPage(() => window.studio.set((s) => ({ node: { ...s.node, managed: false } })))
  assert.ok(await demo('origin').getByRole('button', { name: 'Run the attack' }).isDisabled())
  step('only on a local node that mines at once')
}

await Promise.all([withStudio(findings), withStudio(reviewed), withStudio(demonstrations)])
