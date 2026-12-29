// External analysers next to forge lint. They are tested with the real tools and only if those are
// installed (put them on PATH). Run the suite with a HOME of its own: an analyser may download solc.
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { assert, flat, step, until, withStudio } from './harness.mjs'

async function analysers({ page, rpc, open, project, shot, inPage }) {
  const tools = await rpc('analysers.status')
  const has = Object.fromEntries(tools.map((t) => [t.name, Boolean(t.version)]))
  const p = await open('security')
  const root = await project('security-lab')
  const row = (name) => p.locator(`.sec-tools [data-tool="${name}"]`)
  for (const t of tools) {
    if (has[t.name]) await row(t.name).getByText(t.version, { exact: true }).waitFor()
    else await row(t.name).getByText(t.install).waitFor()
  }
  assert.equal(await p.getByText(/aderyn/i).count(), 0)
  await shot('analysers-status')
  step('each analyser shows its version, or how to get it')
  if (!has.slither) return console.log('SKIPPED running Slither: it is not installed')

  const stat = async (label) => Number(await p.locator('.stat', { hasText: label }).locator('strong').innerText())
  const stats = () => Promise.all(['High', 'Medium', 'Low', 'Style, gas and size'].map(stat))
  const artifact = `${root}/out/Reentrancy.sol/VulnerableBank.json`
  const built = statSync(artifact).mtimeMs
  const run = p.getByRole('button', { name: 'Run Slither' })
  const modal = page.getByRole('dialog', { name: 'Run Slither on this project?' })
  const reported = row('slither').getByText(/\d+ reported/)

  await run.click()
  await modal.getByText('will execute the project’s build steps').waitFor()
  await modal.getByRole('button', { name: 'Cancel' }).click()
  assert.equal(await p.locator('.sec-find').count(), 0, 'nothing runs before the warning is accepted')
  await run.click()
  await modal.getByRole('button', { name: 'Run analyser' }).click()
  await reported.waitFor({ timeout: 90_000 })
  // Two ways of sending ether unsafely; tx.origin and two early divisions; two unchecked addresses.
  // Besides: the compiler version and two low-level calls.
  assert.equal(await reported.innerText(), '10 reported')
  assert.deepEqual(await stats(), [2, 3, 2, 3])
  assert.equal(statSync(artifact).mtimeMs, built, 'the project’s own build is left alone')
  step('Slither reports into the finding list without touching the build')

  // The audit has it at once, without a scan of its own.
  await inPage(async () => (await import('/src/panels/audit-state.ts')).begin())
  const a = await open('audit')
  await a.getByRole('tab', { name: /^Findings/ }).click()
  await a.getByText('0 in the audit, 7 not decided').waitFor()
  await a.getByRole('tab', { name: 'Report' }).click()
  await a.locator('.aud-preview').getByText('Slither, for known patterns').waitFor()
  assert.equal(await a.locator('.aud-preview').getByText('forge lint, for known patterns').count(), 0)
  await open('security')
  step('the audit knows what Slither found')

  await p.getByRole('button', { name: 'Scan', exact: true }).click()
  const reentrancy = p.locator('.sec-find', { hasText: 'reentrancy-eth' })
  await until(async () => (await flat(reentrancy)).includes('forge lint, Slither'), 'the merged entry')
  assert.equal(await reentrancy.count(), 1)
  assert.deepEqual((await stats()).slice(0, 3), [2, 3, 2], 'the same flaws are not counted twice')
  await reentrancy.click()
  const detail = p.locator('.sec-detail')
  await detail.getByText('Why it matters.').waitFor()
  await detail.getByText('Reentrancy in VulnerableBank.withdraw() (src/Reentrancy.sol#17-22)').waitFor()
  await until(async () => (await flat(p.locator('.sec-source .code-line.active'))).includes('msg.sender.call{value: amount}'), 'the flawed line')
  await shot('analysers-merged')
  const size = page.viewportSize()
  await page.setViewportSize({ width: 700, height: 900 })
  await until(async () => { const b = await p.getByRole('button', { name: 'Open in editor' }).boundingBox(); return b.x + b.width <= 700 }, 'the buttons to fit a narrow window')
  await shot('analysers-narrow')
  await page.setViewportSize(size)
  step('both tools are named on one entry, with their explanations')

  await run.click() // accepted already for this project
  await row('slither').getByRole('button', { name: 'Cancel' }).click()
  await row('slither').getByText('Cancelled').waitFor()
  await until(async () => (await p.locator('.sec-find', { hasText: 'Slither' }).count()) === 0, 'the old results of the cancelled tool to go')
  step('a run can be cancelled')

  const file = `${root}/src/Reentrancy.sol`, original = readFileSync(file, 'utf8')
  writeFileSync(file, 'contract { nope')
  await run.click()
  await row('slither').locator('.error-box').waitFor({ timeout: 90_000 })
  assert.match(await row('slither').locator('.error-box').innerText(), /Slither.*(could not analyse|failed)/s)
  await shot('analysers-failed')
  writeFileSync(file, original)
  step('a project that does not compile is an error, not a finding')
}

await withStudio(analysers)
