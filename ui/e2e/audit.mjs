// An audit of the security sample from scope to report, and what happens to its file.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, becomes, flat, step, until, withStudio } from './harness.mjs'

const idle = async (a) => {
  await a.locator('.aud-table').waitFor({ timeout: 60_000 })
  await until(async () => !(await a.getByRole('status').count()), 'the evidence', 60_000)
}

async function whole({ page, open, project, inPage, shot }) {
  const a = await open('audit')
  await a.getByText('No project open').waitFor()
  const root = await project('security-lab')
  const file = join(root, 'audit/audit.json')
  const saved = () => JSON.parse(readFileSync(file, 'utf8'))
  const tab = (name) => a.getByRole('tab', { name: new RegExp(`^${name}`) }).click()
  await a.getByRole('button', { name: 'Start an audit' }).click()
  await idle(a)
  await becomes(() => saved().title, 'security-lab', 'the audit file')

  // Nine contracts; the interface IBank has no code.
  assert.equal(await a.locator('.aud-table tbody tr').count(), 9)
  for (const c of ['VulnerableBank', 'OriginWallet']) await a.getByRole('checkbox', { name: c, exact: true }).check()
  await until(() => saved().scope.length === 2, 'the scope in the file')
  // deposit and withdraw; send and receive. Nobody is kept out of the bank or of receive.
  const stat = (label) => a.locator('.stat', { hasText: label }).locator('strong').innerText()
  assert.deepEqual([await stat('Contracts in scope'), await stat('Entry points'), await stat('Anyone can change state')], ['2 of 9', '4', '3'])
  await shot('audit-scope')

  await tab('Attack surface')
  await a.getByRole('tab', { name: 'Everything' }).click()
  const entry = (name) => flat(a.locator(`[data-entry="${name}"]`))
  assert.match(await entry('VulnerableBank.withdraw()'), /Anyone.*Writes after a call.*balanceOf \(after a call\).*msg\.sender\.call with ether/)
  assert.doesNotMatch(await entry('VulnerableBank.deposit()'), /Writes after a call/)
  assert.match(await entry('OriginWallet.send(address,uint256)'), /Checks tx\.origin.*tx\.origin == owner/)
  await shot('audit-surface')
  step('scope and attack surface')

  await tab('Checklist')
  const topic = (id) => a.locator(`[data-topic="${id}"]`)
  assert.match(await flat(topic('reentrancy')), /1 scanner finding.*Functions in scope that write state after calling out \(1\): VulnerableBank\.withdraw/)
  assert.match(await flat(topic('origin')), /OriginWallet\.send/)
  assert.doesNotMatch(await flat(topic('oracle')), /SpotLender/, 'not in scope')
  await topic('oracle').getByLabel(/^Result/).selectOption({ label: 'Does not apply' })
  await topic('oracle').getByLabel(/^Notes/).fill('No prices are used.')
  await topic('oracle').getByLabel(/^Notes/).blur()
  await until(() => saved().checklist.oracle?.note === 'No prices are used.' && saved().checklist.oracle.answer === 'na', 'the answer in the file')
  await topic('reentrancy').getByRole('button', { name: 'Finding' }).click()
  await a.getByRole('heading', { name: 'F-01' }).waitFor()
  step('checklist with evidence, and a finding from it')

  await a.getByLabel('Title', { exact: true }).fill('Anyone can empty the bank | by re-entering')
  await a.getByLabel('Likelihood').selectOption({ label: 'High' })
  await a.getByLabel('Impact').selectOption({ label: 'High' })
  await a.locator('.aud-head').getByText('Critical').waitFor()
  await a.getByRole('combobox', { name: 'Test', exact: true }).selectOption({ label: 'ReentrancyTest.test_ExploitDrainsVulnerableBank' })
  await a.getByRole('button', { name: 'Run proof' }).click()
  await a.getByText('Flaw reproduced').waitFor({ timeout: 60_000 })
  // Marking it fixed does not make it so.
  await a.getByLabel('Status').selectOption({ label: 'Fixed' })
  await a.locator('.note', { hasText: 'the proof still shows the flaw' }).waitFor()
  await shot('audit-finding')

  // The fix: clear the balance first.
  const path = join(root, 'src/Reentrancy.sol'), source = readFileSync(path, 'utf8')
  const call = source.split('\n').find((l) => l.includes('msg.sender.call{value: amount}("");')), late = '        balanceOf[msg.sender] = 0; // too late\n'
  assert.ok(source.includes(late))
  writeFileSync(path, source.replace(late, '').replace(call, `        balanceOf[msg.sender] = 0;\n${call}`))
  await a.getByRole('button', { name: 'Run proof' }).click()
  await a.getByText('No longer reproduced').waitFor({ timeout: 60_000 })
  assert.equal(await a.locator('.note').count(), 0)
  // Any later change makes the proof out of date.
  writeFileSync(path, `${readFileSync(path, 'utf8')}// touched\n`)
  await inPage(() => window.studio.refreshFiles())
  await a.locator('.note', { hasText: 'changed since the fix was proven' }).waitFor()
  await a.getByRole('button', { name: 'Run proof' }).click()
  await until(async () => (await a.locator('.note').count()) === 0, 'the proof to be current again', 60_000)
  step('a proof shows the flaw, then the fix, and goes stale with the code')

  // A second one, by hand, with a test still to be written.
  await a.getByRole('button', { name: 'New finding' }).click()
  await a.getByRole('heading', { name: 'F-02' }).waitFor()
  await a.getByLabel('Title', { exact: true }).fill('Second')
  await a.getByLabel('Impact').selectOption({ label: 'None, for information' })
  await a.getByRole('button', { name: 'Write a new test' }).click()
  await page.locator('[data-panel="editor"] .edt-tab.on', { hasText: 'F02.t.sol' }).waitFor()
  assert.match(readFileSync(join(root, 'test/audit/F02.t.sol'), 'utf8'), /contract F02Proof is Test/)
  await open('audit')
  await a.getByRole('button', { name: 'Run proof' }).click()
  await a.getByText('Did not run').waitFor({ timeout: 60_000 })
  await a.getByText('remove vm.skip').waitFor()
  step('a new proof compiles, and says that it is still empty')

  await tab('Report')
  await a.getByText('checklist topics are not checked').waitFor()
  await a.getByText('F-02 has no description.').waitFor()
  await a.getByRole('button', { name: 'Save as Markdown' }).click()
  await a.getByRole('button', { name: 'Save as HTML' }).click()
  await until(() => ['md', 'html'].every((x) => existsSync(join(root, `audit/report.${x}`))), 'both reports')
  const md = readFileSync(join(root, 'audit/report.md'), 'utf8'), html = readFileSync(join(root, 'audit/report.html'), 'utf8')
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex')
  assert.ok(md.includes(`| \`src/Reentrancy.sol\` | \`${hash}\` |`) && !md.includes('| `src/SpotOracle.sol'))
  assert.match(md, /\| Critical \| 1 \| 0 \| 1 \| 0 \|/)
  assert.match(md, /### F-01: Anyone can empty the bank \\\| by re-entering[\s\S]*the flaw was no longer reproduced/)
  assert.match(md, /\| Prices and other outside data \| Does not apply \| No prices are used\. \|/)
  assert.ok(html.includes("default-src 'none'") && html.includes('<h1>Security review: security-lab</h1>') && !/<script|<img|<a /.test(html))
  await shot('audit-report')
  step('the report names the exact files and does not hide what is missing')

  // Opening the tab must not build it twice: the second time takes the cursor out of a field.
  assert.equal(await inPage(async () => {
    const { useAudit } = await import('/src/panels/audit-state.ts')
    useAudit.setState({ tab: 'findings' })
    await new Promise((r) => queueMicrotask(r))
    const field = document.querySelector('[data-panel=audit] textarea')
    await new Promise((r) => setTimeout(r, 300))
    return field?.isConnected
  }), true, 'the fields were replaced after they had been shown')

  // Leaving at once loses nothing, and the other project does not get it.
  await tab('Findings')
  await a.getByLabel('Description, in Markdown').fill('typed just before leaving')
  await inPage(() => window.studio.closeProject())
  await until(() => saved().issues.some((i) => i.description === 'typed just before leaving'), 'the last words')
  await inPage(async (path) => window.studio.openProject(path), root)
  await tab('Findings')
  await a.getByText('Anyone can empty the bank').waitFor()
  step('the audit is there again after closing the project')

  // Changed by hand or by git.
  const text = readFileSync(file, 'utf8')
  writeFileSync(file, text.replace('Second', 'Renamed outside'))
  await inPage(() => window.studio.refreshFiles())
  await a.locator('.aud-item', { hasText: 'Renamed outside' }).waitFor()
  writeFileSync(file, '{ broken')
  await inPage(() => window.studio.refreshFiles())
  await a.getByText('not valid JSON').waitFor()
  assert.equal(readFileSync(file, 'utf8'), '{ broken', 'a file that cannot be read is never overwritten')
  step('changes from outside, and a broken file')
}

/** One scan, and one list of what it found, for Security and for Audit. */
async function shared({ page, open, project, rpc, inPage, shot }) {
  const root = await project('security-lab')
  const file = join(root, 'audit/audit.json'), saved = () => JSON.parse(readFileSync(file, 'utf8')).issues
  const s = await open('security')
  const stat = async (label) => Number(await s.locator('.stat', { hasText: label }).locator('strong').innerText())
  await s.getByRole('button', { name: 'Scan', exact: true }).click()
  await s.locator('.sec-find').first().waitFor()
  // Worst first, also in what is shown beside the list.
  assert.match(await flat(s.locator('.sec-detail')), /^High/)
  await s.locator('.sec-find', { hasText: 'tx-origin' }).click()
  await s.getByRole('button', { name: 'Add to audit' }).click()
  const a = await open('audit')
  await a.getByRole('heading', { name: 'F-01' }).waitFor()
  assert.match(await a.getByLabel('Recommendation').inputValue(), /msg\.sender/)
  await a.locator('.aud-head').getByText('Medium', { exact: true }).waitFor()
  // The other six, without another scan.
  const left = a.getByRole('region', { name: 'Reported by scanners, not decided' }).locator('.aud-item')
  assert.equal(await left.count(), 6)
  assert.match(await flat(left.first()), /^High/)
  await a.getByText('1 in the audit, 6 not decided').waitFor()

  await open('security')
  assert.match(await flat(s.locator('.sec-find', { hasText: 'tx-origin' })), /F-01.*Open/)
  assert.equal(await s.getByText('Files have changed since this scan').count(), 0, 'the audit is no source')
  await s.getByRole('button', { name: 'Open in audit' }).click()
  await a.getByRole('heading', { name: 'F-01' }).waitFor()
  step('a finding taken up in Security is known there, and the audit lists the rest')

  // No flaw: here from Security …
  await open('security')
  await s.locator('.sec-find', { hasText: 'divide-before-multiply' }).first().click()
  await s.getByRole('button', { name: 'Not a flaw' }).click()
  await until(async () => (await stat('Medium')) === 2, 'one risk less')
  await s.getByRole('tab', { name: /^Not a flaw/ }).click()
  assert.match(await flat(s.locator('.sec-find')), /divide-before-multiply.*F-02.*Not a flaw/)
  await becomes(() => saved().map((i) => [i.id, i.status, i.origin]), [['F-01', 'open', 'forge lint: tx-origin'], ['F-02', 'rejected', 'forge lint: divide-before-multiply']], 'both decisions in the file')
  // … and from the audit, where the next one comes up.
  await open('audit')
  await left.nth(1).click()
  const second = await flat(left.nth(2))
  await a.getByRole('button', { name: 'Not a flaw', exact: true }).click()
  await until(async () => (await left.count()) === 4, 'one less to decide on')
  assert.equal(await flat(left.and(a.locator('.on'))), second)
  assert.equal(await a.getByRole('region', { name: 'Not a flaw' }).locator('.aud-item').count(), 2)
  await shot('audit-shared')
  await a.getByRole('tab', { name: 'Report' }).click()
  await a.getByText('4 things that scanners report are not decided on').waitFor()
  assert.doesNotMatch(await a.locator('.aud-preview').innerText(), /F-02|F-03/)
  // Taken back.
  await open('security')
  await s.getByRole('button', { name: 'Add to audit' }).click()
  await until(() => saved().find((i) => i.id === 'F-02').status === 'open', 'the other decision')
  step('what is no flaw is set aside in both, and stays out of the report')

  // The project again, with the code moved down: the decisions still belong to the same places.
  const path = join(root, 'src/TxOrigin.sol')
  await inPage(() => window.studio.closeProject())
  writeFileSync(path, `\n\n\n${readFileSync(path, 'utf8')}`)
  await inPage((p) => window.studio.openProject(p), root)
  await open('security')
  await s.getByText('Not scanned yet').waitFor()
  await s.getByRole('button', { name: 'Scan', exact: true }).click()
  await until(async () => /F-01.*Open/.test(await flat(s.locator('.sec-find', { hasText: 'tx-origin' }))), 'the finding, three lines further down')
  step('decisions are kept with the project, and follow the code')

  await rpc('project.write', { path: 'test/Bad.t.sol', content: 'pragma solidity ^0.8.20; import {Test} from "forge-std/Test.sol"; contract BadTest is Test { function test_Rule() public pure { assertEq(uint256(1), 2); } }' })
  await inPage(async () => (await import('/src/panels/tests-state.ts')).run('bad', { matchContract: '^BadTest$' }))
  const t = await open('tests')
  await t.getByRole('button', { name: 'Add to audit' }).click()
  await a.getByRole('heading', { name: 'F-04' }).waitFor()
  // Its own test is the proof, and it shows the flaw by failing.
  await a.getByRole('button', { name: 'Run proof' }).click()
  await a.getByText('Flaw reproduced').waitFor({ timeout: 60_000 })
  step('a finding from a failing test')
}

/** A proof started from a test's set-up, one made from a campaign's counterexample, and both in the report. */
async function proofs({ open, project, inPage, shot }) {
  const root = await project('starter')
  const file = join(root, 'audit/audit.json'), saved = () => JSON.parse(readFileSync(file, 'utf8')).issues
  const a = await open('audit')
  await a.getByRole('button', { name: 'Start an audit' }).click()
  await idle(a)
  await a.getByRole('checkbox', { name: 'Vault', exact: true }).check()
  await a.getByRole('tab', { name: /^Findings/ }).click()
  await a.getByRole('button', { name: 'New finding' }).click()
  await a.getByRole('heading', { name: 'F-01' }).waitFor()
  await a.getByRole('combobox', { name: 'File', exact: true }).selectOption('src/Vault.sol')
  await inPage(() => window.studio.build())
  await a.getByRole('combobox', { name: 'Start from' }).selectOption({ label: 'The set-up of VaultTest' })
  await shot('audit-start-from')
  await a.getByRole('button', { name: 'Write a new test' }).click()
  const path = join(root, 'test/audit/F01.t.sol')
  await until(() => saved()[0].proof, 'the proof')
  const written = readFileSync(path, 'utf8')
  assert.ok(written.includes('import {VaultTest} from "../../test/Vault.t.sol";') && written.includes('import {Vault} from "../../src/Vault.sol";') && written.includes('contract F01Proof is VaultTest {'))
  // The vault that setUp made is there. Also in the file: what must not get into the report, and what could end its block.
  writeFileSync(path, written.replace(/ *vm\.skip.*\n/, `        assertEq(vault.totalDeposits(), 0);\n        // https://eth.example/v2/Zm9vYmFyYmF6cXV4MTIz ${process.env.HOME}/notes\n        /*\n\`\`\`\n<img src=x onerror=alert(1)>\n        */\n`))
  await open('audit')
  await a.getByRole('button', { name: 'Run proof' }).click()
  await a.getByText('Flaw reproduced').waitFor({ timeout: 60_000 })
  step('a new proof starts from the set-up of a test, and runs')

  await inPage(async () => {
    const { call } = await import('/src/backend.ts')
    await call('project.write', { path: 'test/Bad.t.sol', content: 'pragma solidity ^0.8.20; import {Test} from "forge-std/Test.sol"; contract BadTest is Test { function testFuzz_Small(uint256 x) public pure { assertLt(x, 1000); } }' })
    await (await import('/src/panels/tests-state.ts')).run('bad', { matchContract: '^BadTest$' })
  })
  const t = await open('tests')
  await t.getByRole('button', { name: 'Add to audit' }).click()
  await until(() => saved()[1]?.proof, 'the finding')
  assert.deepEqual([saved()[1].proof.path, saved()[1].proof.contract, saved()[1].proof.shows], ['test/audit/F02.t.sol', 'F02Proof', 'fails'])
  assert.match(readFileSync(join(root, 'test/audit/F02.t.sol'), 'utf8'), /contract F02Proof is BadTest \{[\s\S]*function test_F02\(\) public \{[\s\S]*call\(hex"/)
  await a.getByRole('heading', { name: 'F-02' }).waitFor()
  await a.getByRole('button', { name: 'Run proof' }).click()
  await a.getByText('Flaw reproduced').waitFor({ timeout: 60_000 })
  step('a failing fuzz test leaves a proof that repeats its input')

  await a.getByRole('tab', { name: /^Report/ }).click()
  const save = a.getByRole('button', { name: 'Save as HTML' })
  await until(() => save.isEnabled(), 'the report to be complete', 60_000)
  await a.getByRole('button', { name: 'Save as Markdown' }).click()
  await save.click()
  await until(() => ['md', 'html'].every((x) => existsSync(join(root, `audit/report.${x}`))), 'both reports')
  const md = readFileSync(join(root, 'audit/report.md'), 'utf8'), html = readFileSync(join(root, 'audit/report.html'), 'utf8')
  assert.match(md, /The file `test\/audit\/F01\.t\.sol`:\n\n````solidity\n[\s\S]*contract F01Proof is VaultTest[\s\S]*\n````\n/)
  assert.ok(md.includes('// (removed) ~/notes') && !md.includes('eth.example') && !md.includes(`${process.env.HOME}/`))
  assert.ok(html.includes('contract F01Proof is VaultTest') && html.includes('&lt;img src=x') && !/<img|<script/.test(html))
  const forge = execFileSync('forge', ['--version'], { encoding: 'utf8' }).match(/Version: (\S+)/)[1]
  assert.ok(md.includes(`- forge ${forge}`), md)
  assert.match(md, /- Solidity compiler 0\.8\.\d+[^,]*, optimizer (on \(\d+ runs\)|off), via_ir off, EVM version \w+/)
  await shot('audit-report-proofs')
  step('the report holds the code of the proofs and the versions, and nothing private')
}

/** A layout saved before the panel existed gets it, and keeps the rest as it was. */
async function layouts({ page, rpc, inPage }) {
  await page.getByRole('button', { name: 'Test', exact: true }).click()
  await page.locator('.dv-tab', { hasText: 'Audit' }).waitFor()
  await page.locator('.dv-tab', { hasText: 'Coverage' }).first().click()
  await until(async () => (await rpc('store.get', { key: 'layout-test' }))?.known, 'the layout to be saved')
  const old = await rpc('store.get', { key: 'layout-test' })
  delete old.known
  const drop = (n) => { if (Array.isArray(n)) return n.forEach(drop); if (n && typeof n === 'object') { if (Array.isArray(n.views)) n.views = n.views.filter((v) => v !== 'audit' && v !== 'gas'); Object.values(n).forEach(drop) } }
  drop(old.layout)
  for (const id of ['audit', 'gas']) delete old.layout.panels[id]
  await page.waitForTimeout(1000)
  await rpc('store.set', { key: 'layout-test', value: old })
  await page.reload()
  await page.getByRole('button', { name: 'Test', exact: true }).click()
  await page.locator('.dv-tab', { hasText: 'Audit' }).waitFor()
  const tabs = await inPage(() => [...document.querySelectorAll('.dock')].filter((d) => getComputedStyle(d).visibility === 'visible').flatMap((d) => [...d.querySelectorAll('.dv-tab')].map((t) => t.innerText.trim())))
  assert.ok(!tabs.includes('Gas') && tabs.includes('Coverage'), `a panel closed on purpose stays closed: ${tabs}`)
  step('an older layout gets the new panel and keeps its own')
}

await Promise.all([withStudio(whole), withStudio(shared), withStudio(layouts)])
await withStudio(proofs)
