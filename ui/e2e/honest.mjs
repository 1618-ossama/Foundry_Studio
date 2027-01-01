// What the app says about the last build, messages that stay and can be read again, and the tests of one file.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, flat, sleep, step, until, withStudio } from './harness.mjs'

const parts = ({ page, inPage }) => ({
  status: page.locator('.statusbar .build-status'),
  errors: page.locator('.toast.error'),
  tab: (panel, name) => panel.getByRole('tab', { name }).click(),
  idle: () => until(() => inPage(() => !window.studio.get().building), 'the build to end', 60_000),
  state: () => inPage(() => window.studio.get().lastBuild.state),
})

/** Every way a build can end, on the four places that speak of it. */
async function outcomes(studio) {
  const { page, open, project, inPage, dir, shot } = studio
  const { status, errors, tab, idle, state } = parts(studio)
  // The fuzzers need not be here to see what their tab says.
  const programs = ['medusa', 'echidna', 'crytic-compile'].map((name) => ({ name, path: `/opt/${name}`, version: '1.0', install: '' }))
  await page.route('**/rpc', (route) => (route.request().postDataJSON().method === 'fuzzers.status' ? route.fulfill({ json: { ok: programs } }) : route.fallback()))
  const home = await open('home')
  const lastBuild = home.locator('.stat', { hasText: 'Last build' })

  const root = await project('starter')
  const vault = join(root, 'src/Vault.sol'), good = readFileSync(vault, 'utf8')
  await until(async () => /^Built \d\d:\d\d$/.test((await status.innerText()).trim()), 'the time of the build in the status bar')
  assert.match(await status.getAttribute('title'), /Built at \d\d:\d\d in [\d.,]+ m?s\./)
  assert.match(await flat(lastBuild), /No errors \| Built \d\d:\d\d, \d+ warnings?/)
  assert.equal(await errors.count(), 0)
  step('a build that succeeded says when')

  // Opened again, with what the build left on disk.
  await inPage((p) => window.studio.openProject(p), root)
  const problems = await open('problems')
  await problems.getByText('Not built yet in this session').waitFor()
  assert.ok(await inPage(() => window.studio.get().contracts.length > 0), 'the old artifacts are there')
  assert.equal(await status.innerText(), 'Not built yet')
  assert.match(await flat(lastBuild), /Not built yet in this session/)
  assert.equal(await page.getByText(/No (errors|problems)/).count(), 0)
  await shot('honest-never')
  step('old artifacts are no build of this session')

  writeFileSync(vault, good.replace('totalDeposits += msg.value;', 'totalDeposits += oops; also;'))
  await problems.getByRole('button', { name: 'Build', exact: true }).click()
  await problems.locator('.prb-list button').first().waitFor()
  await until(async () => (await status.innerText()) === '2 errors', 'the errors in the status bar')
  assert.match(await flat(lastBuild), /2 errors/)
  await errors.filter({ hasText: 'Build failed: Undeclared identifier' }).waitFor()
  // The same failure again is not a second message.
  await inPage(() => window.studio.build())
  await errors.getByText('2 times').waitFor()
  assert.equal(await errors.count(), 1)

  // Without artifacts: the fuzzers have nothing to offer, and the reason is the build.
  await inPage(() => window.studio.adoptContracts({ contracts: [], others: [], builds: {}, cheatcodes: null }))
  const tests = await open('tests')
  await tab(tests, 'Medusa and Echidna')
  await tests.getByText('The build failed').waitFor()
  assert.equal(await tests.getByText('No contract with a property').count(), 0)
  await shot('honest-fuzzers')
  await tests.getByRole('button', { name: 'Open Problems' }).click()
  step('compiler errors: counted, and the fuzzers name the cause')

  writeFileSync(vault, good)
  await inPage(() => window.studio.build())
  await until(async () => /^Built/.test(await status.innerText()), 'the build after the fix')
  assert.equal(await errors.count(), 0, 'the message about the last failure goes with it')
  await tab(problems, 'Messages')
  assert.match(await flat(problems.locator('.prb-messages')), /\d\d:\d\d:\d\d \| Error \| Build failed: Undeclared identifier.* \(2 times\)/)
  await open('tests')
  await tests.getByText('No contract with a property').waitFor()
  step('success after a fix')

  // Settings that cannot be read, in a project of somebody else's.
  const theirs = join(dir, 'theirs')
  mkdirSync(join(theirs, 'src'), { recursive: true })
  writeFileSync(join(theirs, 'foundry.toml'), '[profile.default\nsrc = "src"\n')
  writeFileSync(join(theirs, 'src/A.sol'), 'pragma solidity ^0.8.20; contract A {}\n')
  await inPage((p) => window.studio.openProject(p), theirs)
  await open('problems')
  await tab(problems, 'Problems')
  await problems.getByRole('button', { name: 'Build', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Do you trust this project?' })
  await dialog.getByRole('button', { name: 'Do not run it' }).click()
  await page.locator('.toast.note', { hasText: 'Nothing of this project is run until you trust it' }).waitFor()
  await idle()
  assert.equal(await errors.count(), 0, 'your own no is no error')
  assert.equal(await state(), 'never')
  await problems.getByRole('button', { name: 'Build', exact: true }).click()
  await dialog.getByRole('button', { name: 'Trust and continue' }).click()
  await problems.getByText(/The build failed at \d\d:\d\d: forge build failed/).waitFor()
  await problems.locator('.error-box').getByText('TOML parse error at line 1').waitFor()
  assert.equal(await status.innerText(), 'Build failed')
  await shot('honest-toml')
  await tab(problems, 'Output')
  // Of the app's own runs, only those that failed.
  const runs = problems.locator('.prb-jobs li')
  await runs.filter({ hasText: 'forge config --json' }).filter({ hasText: 'Exit 1' }).first().waitFor()
  assert.equal(await runs.filter({ hasText: 'forge config' }).filter({ hasText: 'Done' }).count(), 0)
  assert.ok((await runs.filter({ hasText: 'forge build' }).filter({ hasText: 'Done' }).count()) >= 2)
  await home.getByText('The build failed').first().waitFor({ state: 'attached' })
  writeFileSync(join(theirs, 'foundry.toml'), '[profile.default]\nsrc = "src"\n')
  await inPage(() => window.studio.build())
  // Readable settings ask for less than unreadable ones could, so there is no new question.
  await until(async () => /^Built/.test(await status.innerText()), 'the build with the settings mended')
  step('an unreadable foundry.toml: the reason stays in Problems, and Output shows the run that failed')
}

/** Errors wait for the reader, others go by themselves but not from under the pointer. */
async function messages(studio) {
  const { page, open, inPage, shot } = studio
  const { errors, tab } = parts(studio)
  const say = (...args) => inPage((args) => window.studio.toast(...args), args)
  const toast = (text) => page.locator('.toast', { hasText: text })
  const started = Date.now()
  await say('error', 'It broke', 'the long story')
  await say('info', 'Copied')
  await say('info', 'Read me', 'more about it')
  await toast('Read me').getByText('Details').click()
  await page.mouse.move(5, 5)
  await toast('Copied').waitFor({ state: 'detached', timeout: 6000 })
  assert.ok(Date.now() - started >= 3000, 'not at once either')
  await say('info', 'Under the pointer')
  await toast('Under the pointer').hover()
  await sleep(12_500 - (Date.now() - started))
  assert.equal(await toast('It broke').count(), 1, 'an error is still there after 12 s')
  assert.equal(await toast('Read me').getByText('more about it').isVisible(), true, 'one that is open, too')
  assert.equal(await toast('Under the pointer').count(), 1, 'and one under the pointer')
  await page.mouse.move(5, 5)
  await toast('Under the pointer').waitFor({ state: 'detached', timeout: 6000 })
  await toast('Read me').getByRole('button', { name: 'Dismiss' }).click()
  step('an error stays, other messages close unless they are being read')

  for (let i = 1; i <= 6; i++) await say('error', `Failure ${i}`)
  await page.getByText('3 earlier errors').waitFor()
  assert.equal(await errors.count(), 4)
  await shot('honest-messages')
  await page.getByRole('button', { name: 'Show in Messages' }).click()
  const list = (await open('problems')).locator('.prb-messages')
  assert.deepEqual((await list.locator('li').allInnerTexts()).map((t) => t.split('\n').find((l) => /Failure|broke|Read|Copied|Under/.test(l))),
    ['Failure 6', 'Failure 5', 'Failure 4', 'Failure 3', 'Failure 2', 'Failure 1', 'Under the pointer', 'Read me', 'Copied', 'It broke'])
  await list.locator('li', { hasText: 'It broke' }).getByText('Details').click()
  await list.getByText('the long story').waitFor()
  await errors.last().getByRole('button', { name: 'Dismiss' }).click()
  await page.getByText('2 earlier errors').waitFor()
  await page.getByRole('button', { name: 'Dismiss all' }).click()
  assert.equal(await page.locator('.toasts > *').count(), 0)
  assert.equal(await list.locator('li').count(), 10, 'what is dismissed can still be read')
  await tab(page.locator('[data-panel="problems"]'), 'Problems')
  step('four at once, the rest counted, all of them listed')
}

/** The editor's button. */
async function oneFile(studio) {
  const { page, open, project, inPage } = studio
  const { status, errors, idle, state } = parts(studio)
  const root = await project('starter')
  writeFileSync(join(root, 'test/Other.t.sol'), 'pragma solidity ^0.8.20;\ncontract Other { oops }\n')
  // Brackets mean something in a filter.
  const path = 'test/One[1].t.sol'
  writeFileSync(join(root, path), 'pragma solidity ^0.8.20;\ncontract OneTest {\n    function test_one() public pure {}\n}\n')
  const tests = await open('tests')
  await tests.getByLabel('Test name filter (regex)').fill('nothing_matches')
  await tests.getByRole('tab', { name: 'History' }).click()
  await inPage((p) => window.studio.openFile(p), path)
  const ed = await open('editor')
  await ed.locator('.view-line', { hasText: 'test_one' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('\n    function test_two() public pure { assert(false); }')
  await inPage(() => { window.starts = 0; let last = window.studio.get().jobs.at(-1)?.id ?? 0; window.studio.useStore.subscribe((s) => { for (const j of s.jobs) if (j.id > last && j.args[0] === 'test') { last = j.id; window.starts++ } }) })
  await ed.getByRole('button', { name: 'Run tests' }).click()
  await tests.locator('.tests-row', { hasText: 'test_two' }).waitFor({ timeout: 60_000 })
  assert.ok(readFileSync(join(root, path), 'utf8').includes('test_two'), 'it is saved first')
  // The tests of the starter are not among them, and an error in another file does not matter.
  assert.deepEqual((await tests.locator('.tests-row .mono').allInnerTexts()).sort(), ['test_one()', 'test_two()'])
  assert.equal(await inPage(() => window.starts), 1)
  assert.equal(await tests.getByLabel('Test name filter (regex)').inputValue(), 'nothing_matches', 'the filter is left alone')
  // Saving also builds, as always, and that does see the other file.
  await until(async () => (await state()) === 'errors', 'the build after the tests', 60_000)
  await idle()
  step('the editor runs the tests of its file, saved')

  // An error that is mended by the time the tests run does not stay in the status bar.
  writeFileSync(join(root, 'test/Other.t.sol'), 'pragma solidity ^0.8.20;\ncontract Other {}\n')
  await open('editor')
  await ed.getByRole('button', { name: 'Run tests' }).click()
  await until(async () => /^Built/.test(await status.innerText()), 'a new build', 60_000)
  assert.equal(await errors.count(), 0)
  step('a run that compiles looks at the last failure again')

  await inPage(() => { window.studio.openPanel('tests') })
  await tests.getByRole('button', { name: /^Conditions/ }).click()
  await tests.getByLabel('Fuzz runs').fill('many')
  await open('editor')
  await ed.getByRole('button', { name: 'Run tests' }).click()
  await errors.filter({ hasText: '“Fuzz runs” under Conditions is not valid' }).waitFor()
  assert.equal(await inPage(() => window.starts), 2)
  step('conditions that are not valid stop it')
}

await Promise.all([outcomes, messages, oneFile].map((f) => withStudio(f)))
