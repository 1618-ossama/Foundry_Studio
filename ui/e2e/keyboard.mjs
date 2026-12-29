// Real key presses: dialogs that keep the focus and give it back, the command palette, what is said when a
// long run ends, and the divider of a split view.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, step, until, withStudio } from './harness.mjs'

const parts = ({ page, inPage }) => {
  const press = (key) => page.keyboard.press(key)
  /** What has the focus: its name, and the dialog it is in. */
  const focus = () => inPage(() => {
    const at = document.activeElement
    return { name: at === document.body ? 'body' : at.getAttribute('aria-label') ?? at.closest('label')?.querySelector('.field-label')?.textContent ?? at.textContent.trim(), dialog: at.closest('[role="dialog"]')?.getAttribute('aria-label') ?? null }
  })
  const dialog = (name) => page.getByRole('dialog', { name })
  const gone = (name) => dialog(name).waitFor({ state: 'detached' })
  const palette = page.getByRole('combobox', { name: 'Command or panel' })
  const command = async (text) => {
    await press('Control+k')
    await palette.fill(text)
    await press('Enter')
  }
  const back = (locator) => until(() => locator.evaluate((e) => e === document.activeElement), 'the focus to be back')
  /** Tab and Shift+Tab, further than there are controls, never leave the dialog, and come round. */
  const round = async (name) => {
    const first = await focus()
    assert.equal(first.dialog, name)
    for (const key of ['Tab', 'Shift+Tab']) {
      const seen = []
      for (let i = 0; i < 9; i++) {
        await press(key)
        const now = await focus()
        assert.equal(now.dialog, name, `${key} stays in ${name}: ${now.name}`)
        seen.push(now.name)
      }
      assert.ok(seen.includes(first.name), `${key} comes round to ${first.name}: ${seen.join(', ')}`)
    }
  }
  return { press, focus, dialog, gone, palette, command, back, round }
}

async function dialogs(studio) {
  const { page, open, project, inPage, shot } = studio
  const { press, focus, dialog, gone, palette, command, back, round } = parts(studio)

  const explorer = await open('explorer')
  const openFolder = explorer.getByRole('button', { name: /^Open folder/ })
  await openFolder.focus()
  await press('Enter')
  await dialog('Open folder').waitFor()
  assert.equal((await focus()).dialog, 'Open folder')
  assert.notEqual((await focus()).name, 'Close')
  await round('Open folder')
  await press('Escape')
  await gone('Open folder')
  await back(openFolder)
  step('a dialog takes the focus, keeps it, and Escape gives it back')

  const root = await project('starter')
  await open('explorer')
  const vaultRow = explorer.locator('.exp-name[title="foundry.toml"]')
  await vaultRow.focus()
  await press('Delete')
  await dialog('Delete file').waitFor()
  assert.equal((await focus()).name, 'Cancel', 'not the cross, and not the dangerous one')
  await shot('keyboard-delete')
  // The palette on top of it: only the top one hears Escape.
  await press('Control+k')
  await palette.waitFor()
  await press('Tab')
  assert.equal((await focus()).dialog, 'Command palette')
  await press('Escape')
  await gone('Command palette')
  assert.deepEqual(await focus(), { name: 'Cancel', dialog: 'Delete file' })
  await press('Escape')
  await gone('Delete file')
  await back(vaultRow)
  step('two on top of each other close one at a time')

  // A click on its text does not let the keyboard out.
  await press('Delete')
  await dialog('Delete file').locator('p').first().click()
  await press('Tab')
  assert.equal((await focus()).dialog, 'Delete file')
  // Clicking outside still closes.
  await page.mouse.click(5, 5)
  await gone('Delete file')
  await back(vaultRow)
  // What it was opened from is gone: the focus goes to its panel.
  writeFileSync(join(root, 'gone.txt'), 'x')
  await inPage(() => window.studio.refreshFiles())
  await explorer.locator('.exp-name[title="gone.txt"]').focus()
  await press('Delete')
  await dialog('Delete file').waitFor()
  await press('Tab')
  await press('Enter')
  await gone('Delete file')
  await until(() => inPage(() => document.activeElement?.getAttribute('data-panel') === 'explorer'), 'the focus on the panel')
  step('click outside closes; a row that is gone leaves the focus in its panel')

  await inPage(() => window.studio.openFile('src/Vault.sol'))
  const editor = await open('editor')
  await editor.locator('.view-line', { hasText: 'contract Vault' }).click()
  await press('End')
  await page.keyboard.type(' ')
  const close = editor.getByRole('button', { name: 'Close Vault.sol' })
  await close.focus()
  await press('Enter')
  await dialog('Unsaved changes').waitFor()
  assert.equal((await focus()).name, 'Cancel')
  await round('Unsaved changes')
  await press('Escape')
  await gone('Unsaved changes')
  await back(close)

  // One modal over another: the question about closing the project, over the one about the file.
  await press('Enter')
  await dialog('Unsaved changes').waitFor()
  await command('Close project')
  await until(async () => (await dialog('Unsaved changes').count()) === 2, 'both dialogs')
  assert.equal((await focus()).name, 'Save all', 'what it preselects')
  await press('Escape')
  await until(async () => (await dialog('Unsaved changes').count()) === 1, 'one dialog')
  assert.deepEqual(await focus(), { name: 'Cancel', dialog: 'Unsaved changes' })
  await press('Escape')
  await gone('Unsaved changes')
  await back(close)
  step('dialog over dialog')
}

/** A question in which the safe answer is preselected. */
async function trust(studio) {
  const { open, inPage, dir } = studio
  const { press, focus, dialog, gone, back, round } = parts(studio)
  const theirs = join(dir, 'theirs')
  mkdirSync(join(theirs, 'src'), { recursive: true })
  writeFileSync(join(theirs, 'foundry.toml'), '[profile.default]\nsrc = "src"\n')
  writeFileSync(join(theirs, 'src/A.sol'), 'pragma solidity ^0.8.20; contract A {}\n')
  await inPage((p) => window.studio.openProject(p), theirs)
  const problems = await open('problems')
  const build = problems.getByRole('button', { name: 'Build', exact: true })
  await build.focus()
  await press('Enter')
  const name = 'Do you trust this project?'
  await dialog(name).waitFor()
  assert.equal((await focus()).name, 'Do not run it')
  await round(name)
  await press('Escape')
  await gone(name)
  // The button was busy, and so without focus, while the question was up.
  await until(() => inPage(() => !!document.activeElement.closest('[data-panel="problems"]')), 'the focus in the panel of the button')
  step('the trust question keeps its safe answer preselected')
}

async function paletteAndRuns(studio) {
  const { page, open, project, inPage, rpc, dir, shot } = studio
  const { press, focus, dialog, gone, palette, command, back, round } = parts(studio)
  const said = page.locator('[data-outcomes] p')
  const lastSaid = (text, ms = 60_000) => until(async () => (await said.count()) && (await said.last().innerText()) === text, `“${text}” to be said`, ms)

  const search = page.getByRole('button', { name: /Commands and panels/ })
  await search.focus()
  await press('Enter')
  await palette.waitFor()
  assert.equal(await page.getByRole('listbox', { name: 'Commands' }).getByRole('option').count() > 26, true)
  for (let i = 0; i < 25; i++) await press('ArrowDown')
  assert.equal(await palette.getAttribute('aria-activedescendant'), 'palette-25')
  const seen = () => inPage(() => {
    const on = document.querySelector('.palette [aria-selected="true"]'), list = on.parentElement.getBoundingClientRect(), box = on.getBoundingClientRect()
    return { id: on.id, inside: box.top >= list.top - 1 && box.bottom <= list.bottom + 1 }
  })
  assert.deepEqual(await seen(), { id: 'palette-25', inside: true })
  await shot('keyboard-palette')
  for (let i = 0; i < 26; i++) await press('ArrowUp')
  assert.equal((await seen()).inside, true, 'round to the end')
  await press('Tab')
  assert.equal((await focus()).dialog, 'Command palette')
  await press('Escape')
  await gone('Command palette')
  await back(search)
  step('the palette: a named combobox whose selection stays in view, and Escape gives the focus back')

  // A panel that opens by itself, such as when a run has ended, takes the focus only from someone who is not in a dialog.
  await press('Control+k')
  await palette.waitFor()
  await inPage(() => window.studio.openPanel('tests'))
  await page.locator('[data-panel="tests"]').waitFor()
  await page.waitForTimeout(300)
  await page.keyboard.type('storage')
  assert.equal(await palette.inputValue(), 'storage')
  await press('Escape')
  await gone('Command palette')
  await until(() => inPage(() => !!document.activeElement.closest('[data-panel="tests"]')), 'the focus in the panel that has opened')
  step('a panel that opens leaves the focus to an open dialog, and gets it afterwards')

  const root = await project('starter')
  await lastSaid('Build succeeded')
  const vault = join(root, 'src/Vault.sol'), good = readFileSync(vault, 'utf8')
  writeFileSync(vault, good.replace('totalDeposits += msg.value;', 'totalDeposits += oops; also;'))
  await command('Build project')
  await lastSaid('Build failed: 2 errors')
  writeFileSync(vault, good)
  await command('Force rebuild')
  await lastSaid('Build succeeded')
  step('a build says how it ended')

  rmSync(join(root, 'test'), { recursive: true })
  rmSync(join(root, 'script'), { recursive: true, force: true })
  mkdirSync(join(root, 'test'))
  writeFileSync(join(root, 'test/Three.t.sol'), 'pragma solidity ^0.8.20;\ncontract ThreeTest {\n    function test_a() public pure {}\n    function test_b() public pure {}\n    function test_c() public pure { assert(false); }\n}\n')
  // A filter left in the panel does not narrow “all”.
  const tests = await open('tests')
  await tests.getByLabel('Test name filter (regex)').fill('nothing_matches')
  await open('home')
  await command('Run all tests')
  await lastSaid('Tests: 2 passed, 1 failed')
  step('“Run all tests” runs them all, and the result is said')

  const divider = tests.getByRole('separator', { name: 'Resize panes' })
  await divider.focus()
  const now = async () => Number(await divider.getAttribute('aria-valuenow'))
  const size = () => divider.evaluate((e) => { const b = e.previousElementSibling.getBoundingClientRect(); return e.getAttribute('aria-orientation') === 'vertical' ? b.width : b.height })
  const vertical = (await divider.getAttribute('aria-orientation')) === 'vertical'
  const start = await now(), width = await size()
  await press(vertical ? 'ArrowRight' : 'ArrowDown')
  assert.equal(await now(), start + 4)
  assert.ok((await size()) > width)
  await press(vertical ? 'ArrowLeft' : 'ArrowUp')
  assert.equal(await now(), start)
  await press('End')
  assert.equal(await now(), 88)
  await press('Home')
  assert.equal(await now(), 12)
  await shot('keyboard-divider')
  step('the divider moves by the arrow keys')

  const coverage = await open('coverage')
  await coverage.getByRole('button', { name: /coverage/i }).first().click()
  await lastSaid('Coverage finished', 90_000)
  step('a coverage run says that it ended')

  await command('Start Anvil node')
  await until(() => inPage(() => window.studio.get().node.running), 'the node')
  await command('Stop node')
  await until(() => inPage(() => !window.studio.get().node.running), 'the node to stop')
  step('the palette starts and stops the node')

  const messy = good.replace('totalDeposits += msg.value;', 'totalDeposits   +=   msg.value;')
  writeFileSync(vault, messy)
  await inPage(() => window.studio.openFile('src/Vault.sol'))
  await (await open('editor')).locator('.view-line', { hasText: 'contract Vault' }).waitFor()
  await open('home')
  await command('Format src/Vault')
  await until(() => !readFileSync(vault, 'utf8').includes('+=   '), 'the file to be formatted', 30_000)
  step('the palette formats the open file')

  await command('Close project')
  await until(() => inPage(() => !window.studio.get().project), 'the project to be closed')
  await press('Control+k')
  await palette.fill('recent starter')
  await page.getByRole('option', { name: /^Open recent project starter/ }).waitFor()
  await press('Enter')
  await until(() => inPage((r) => window.studio.get().project?.root === r, root), 'the project to be open again')
  step('the palette closes a project and opens a recent one')
}

await Promise.all([dialogs, trust, paletteAndRuns].map((f) => withStudio(f)))
