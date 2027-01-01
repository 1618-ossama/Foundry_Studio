// The editor by keyboard: the ways out of it, going to a file, back and forward, and tests from their
// own lines. Lines are worked out from the sample's sources, not read off the screen.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, step, until, withStudio } from './harness.mjs'

/** 1-based number of the first line with `needle`. */
const lineOf = (text, needle) => {
  const n = text.split('\n').findIndex((l) => l.includes(needle))
  assert.ok(n >= 0, `${needle} is in the file`)
  return n + 1
}

await withStudio(async ({ page, project, inPage, open, shot }) => {
  const root = await project('starter')
  const disk = (path) => readFileSync(join(root, path), 'utf8')
  const vault = disk('src/Vault.sol')
  const test = disk('test/Vault.t.sol')
  const ed = page.locator('[data-panel="editor"]')
  const inEditor = () => inPage(() => !!document.activeElement?.closest('.monaco-editor'))
  const focused = () => page.waitForFunction(() => document.activeElement?.closest('.monaco-editor') && !document.activeElement.closest('.find-widget, .quick-input-widget'))
  const selected = (path) => ed.getByRole('tab', { selected: true }).and(ed.getByTitle(path, { exact: true }))
  const openAt = async (path, line) => {
    await inPage(([p, l]) => window.studio.openFile(p, l), [path, line])
    await selected(path).waitFor({ timeout: 30_000 })
    await focused()
  }
  const state = () => inPage(async () => {
    const { useEditor, tabAt } = await import('/src/panels/editor-state.ts')
    const { monaco } = await import('/src/panels/editor-monaco.ts')
    const p = monaco.editor.getEditors()[0].getPosition()
    const path = useEditor.getState().active
    return { path, line: p?.lineNumber, column: p?.column, text: tabAt(path)?.model.getValue() }
  })
  const at = (path, line, what = `${path}:${line}`) => until(async () => {
    const s = await state()
    return s.path === path && s.line === line && s
  }, `the cursor at ${what}`)
  const cursor = (line, column) => inPage(async ([line, column]) => {
    const e = (await import('/src/panels/editor-monaco.ts')).monaco.editor.getEditors()[0]
    e.setPosition({ lineNumber: line, column })
    e.revealLineInCenter(line)
    e.focus()
  }, [line, column])
  /** Back to what is on disk, by undo. */
  const undo = (path) => until(async () => {
    if ((await state()).text === disk(path)) return true
    await page.keyboard.press('Control+z')
  }, `${path} to be as on disk`)

  // ---- ways out ----

  await openAt('src/Vault.sol', 7)
  const indicator = ed.getByRole('button', { name: 'Tab moves focus' })
  await page.keyboard.press('Tab')
  assert.notEqual((await state()).text, vault, 'Tab indents')
  await undo('src/Vault.sol')

  await page.keyboard.press('Control+m')
  await indicator.waitFor()
  await shot('keys-tab-mode')
  await page.keyboard.press('Tab')
  assert.equal(await inEditor(), false, 'Tab leaves')
  await cursor(7, 1)
  await page.keyboard.press('Shift+Tab')
  assert.equal(await inEditor(), false, 'so does Shift+Tab')
  assert.equal((await state()).text, vault)
  await cursor(7, 1)
  await page.keyboard.press('Control+m')
  await indicator.waitFor({ state: 'detached' })
  await page.keyboard.press('Tab')
  assert.ok(await inEditor())
  assert.notEqual((await state()).text, vault)
  await undo('src/Vault.sol')
  step('Ctrl+M switches what Tab does, and says so')

  // The browser engine of the packaged app has no EditContext, and the editor types into a text field there.
  for (const editContext of [true, false]) {
    await inPage(async (editContext) => (await import('/src/panels/editor-monaco.ts')).monaco.editor.getEditors()[0].updateOptions({ editContext }), editContext)
    await until(async () => (await ed.locator('.monaco-editor .native-edit-context').count() > 0) === editContext, 'the way of typing')
    for (const keys of ['Tab', 'Shift+Tab']) {
      await cursor(7, 1)
      await page.keyboard.press('Escape')
      await page.keyboard.press(keys)
      assert.equal(await inEditor(), false, `Escape, ${keys} leaves`)
      assert.equal((await state()).text, vault)
    }
    // Escape closes what is open first, and that one does not count.
    await cursor(7, 1)
    await page.keyboard.press('Control+f')
    await ed.locator('.find-widget.visible').waitFor()
    await page.keyboard.press('Escape')
    await ed.locator('.find-widget.visible').waitFor({ state: 'detached' })
    await focused()
    await page.keyboard.press('Tab')
    assert.ok(await inEditor(), 'after closing the find bar Tab indents')
    await undo('src/Vault.sol')
    await cursor(lineOf(vault, 'if (!ok)'), 100)
    await page.keyboard.press('Enter')
    await page.keyboard.type('msg.')
    const suggest = ed.locator('.suggest-widget.visible')
    await suggest.waitFor({ timeout: 30_000 })
    await page.keyboard.press('Escape')
    await suggest.waitFor({ state: 'detached' })
    const before = (await state()).text
    await page.keyboard.press('Tab')
    assert.ok(await inEditor(), 'after closing the suggestions Tab indents')
    assert.notEqual((await state()).text, before)
    // Anything typed in between takes the Escape back.
    await page.keyboard.press('Escape')
    await page.keyboard.type('a')
    await page.keyboard.press('Tab')
    assert.ok(await inEditor())
    await undo('src/Vault.sol')
  }
  step('Escape, then Tab leaves, in both engines; Escape closes lists and bars first')

  // ---- back and forward ----

  const declared = lineOf(vault, 'function deposit')
  const called = lineOf(test, 'vault.deposit')
  await openAt('test/Vault.t.sol', called)
  await ed.getByRole('button', { name: 'Outline' }).waitFor({ timeout: 30_000 })
  await cursor(called, test.split('\n')[called - 1].indexOf('deposit') + 3)
  await page.keyboard.press('F12')
  await at('src/Vault.sol', declared)
  await page.keyboard.press('Alt+ArrowLeft')
  await at('test/Vault.t.sol', called, 'the place F12 was pressed')
  await page.keyboard.press('Alt+ArrowRight')
  await at('src/Vault.sol', declared, 'the definition again')
  // A file closed in between opens again. Closing leaves the focus outside the editor.
  await ed.getByRole('button', { name: 'Close Vault.t.sol' }).click()
  await ed.getByRole('tab', { name: 'Vault.t.sol' }).waitFor({ state: 'detached' })
  await page.keyboard.press('Alt+ArrowLeft')
  await at('test/Vault.t.sol', called, 'the closed file')
  step('Alt+Left and Alt+Right after F12, also into a closed file')

  // ---- going to a file ----

  const dialog = page.getByRole('dialog', { name: 'Go to file' })
  const input = dialog.getByRole('combobox', { name: 'File name' })
  const options = dialog.getByRole('listbox').getByRole('option')
  const chosen = dialog.getByRole('option', { selected: true })
  await page.keyboard.press('Control+p')
  await input.waitFor()
  await options.first().waitFor()
  assert.equal(await options.nth(0).getAttribute('title'), 'test/Vault.t.sol', 'opened lately, on top')
  assert.equal(await options.nth(1).getAttribute('title'), 'src/Vault.sol')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.ok(await inEditor(), 'Escape gives the focus back')

  await page.keyboard.press('Control+p')
  await options.first().waitFor()
  await input.fill('vault')
  // Both are named after what was typed; the one looked at last leads.
  assert.equal(await chosen.getAttribute('title'), 'test/Vault.t.sol')
  await shot('keys-go-to-file')
  await page.keyboard.press('ArrowDown')
  assert.equal(await chosen.getAttribute('title'), 'src/Vault.sol')
  assert.equal(await input.getAttribute('aria-activedescendant'), await chosen.getAttribute('id'))
  await page.keyboard.press('ArrowUp')
  await input.fill('forge std Test.sol')
  assert.equal(await chosen.getAttribute('title'), 'lib/forge-std/src/Test.sol')
  await input.fill('.gitignore')
  assert.equal(await chosen.getAttribute('title'), '.gitignore', 'hidden files are there')
  await input.fill('no such file')
  await dialog.getByText('No matching files').waitFor()
  await input.fill('foundry.toml')
  await page.keyboard.press('Enter')
  await dialog.waitFor({ state: 'detached' })
  await selected('foundry.toml').waitFor()
  await focused()
  await page.keyboard.press('Alt+ArrowLeft')
  await at('test/Vault.t.sol', called, 'where Ctrl+P was pressed')
  // An open file keeps its cursor.
  await page.keyboard.press('Control+p')
  await options.first().waitFor()
  await input.fill('src/vault')
  await page.keyboard.press('Enter')
  await at('src/Vault.sol', declared, 'where the file was left')

  const terminal = await open('terminal')
  await terminal.locator('.xterm').click()
  await page.keyboard.press('Control+p')
  await page.waitForTimeout(300)
  assert.equal(await dialog.count(), 0, 'Ctrl+P belongs to the shell there')
  step('Ctrl+P finds files, by keyboard')

  // ---- tests from their own lines ----

  await openAt('test/Vault.t.sol', 1)
  /** The classes of the marks beside a line, the left one first. */
  const marks = (line) => ed.locator('.monaco-editor').first().evaluate((el, line) => {
    const number = [...el.querySelectorAll('.margin .line-numbers')].find((n) => n.textContent === String(line))
    if (!number) return []
    const top = number.getBoundingClientRect().top
    return [...el.querySelectorAll('.edt-mark')].filter((m) => Math.abs(m.getBoundingClientRect().top - top) < 4)
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((m) => m.className)
  }, line)
  const reveal = (line) => inPage(async (line) => (await import('/src/panels/editor-monaco.ts')).monaco.editor.getEditors()[0].revealLineInCenter(line), line)
  const shows = (line, ...icons) => until(async () => {
    await reveal(line)
    const seen = await marks(line)
    return seen.length === icons.length && seen.every((c, i) => c.includes(`codicon-${icons[i]} `) && !c.includes('edt-off'))
  }, `${icons.join(' and ') || 'no mark'} beside line ${line}`, 90_000)
  /** Clicks the left (0) or right (1) mark of a line with the mouse. */
  const press = async (line, side) => {
    await reveal(line)
    const { x, y } = await until(async () => {
      const number = await ed.locator('.margin .line-numbers', { hasText: new RegExp(`^${line}$`) }).boundingBox({ timeout: 1000 })
      const boxes = await Promise.all((await ed.locator('.edt-mark').all()).map((m) => m.boundingBox({ timeout: 1000 })))
      const box = boxes.filter((b) => b && Math.abs(b.y - number.y) < 4).sort((a, b) => a.x - b.x)[side]
      return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }, `a mark to press beside line ${line}`)
    await page.mouse.click(x, y)
  }
  const contract = lineOf(test, 'contract VaultTest')
  const deposit = lineOf(test, 'function test_DepositUpdatesBalance')
  const revert = lineOf(test, 'function test_RevertWhen')
  await shows(contract, 'run-all')
  await shows(deposit, 'play', 'bug')
  await shows(revert, 'play', 'bug')
  await shows(lineOf(test, 'contract VaultHandler'))
  await shows(lineOf(test, 'function setUp'))
  const ran = () => inPage(() => window.studio.get().runs.at(-1))
  const names = (run) => Object.values(run.result).flatMap((s) => Object.keys(s.test_results).map((k) => k.split('(')[0])).sort()
  const back = async () => {
    await page.locator('[data-panel="tests"]').waitFor()
    await inPage(() => window.studio.openPanel('editor'))
    await selected('test/Vault.t.sol').waitFor()
  }

  // Unsaved text is saved, then run: a wrong expectation makes this test fail.
  await cursor(lineOf(test, 'assertEq(vault.balanceOf(alice), 1 ether)'), 1)
  await inPage(async () => {
    const { tabAt } = await import('/src/panels/editor-state.ts')
    const m = tabAt('test/Vault.t.sol').model
    const [hit] = m.findMatches('assertEq(vault.balanceOf(alice), 1 ether)', false, false, true, null, false)
    m.pushEditOperations([], [{ range: hit.range, text: 'assertEq(vault.balanceOf(alice), 2 ether)' }], () => null)
  })
  await press(deposit, 0)
  await back()
  await shows(deposit, 'error', 'bug')
  assert.ok(disk('test/Vault.t.sol').includes('2 ether'), 'saved before the run')
  assert.deepEqual(names(await ran()), ['test_DepositUpdatesBalance'])
  await shows(revert, 'play', 'bug')
  await shows(contract, 'error')
  await shot('keys-marks-failed')

  // By keyboard: the test the cursor is in.
  await cursor(revert + 2, 9)
  await page.keyboard.press('Control+Enter')
  await back()
  await shows(revert, 'pass', 'bug')
  assert.deepEqual(names(await ran()), ['test_RevertWhen_WithdrawingTooMuch'])

  // The contract's mark runs all of its tests and no others.
  await press(contract, 0)
  await back()
  await shows(lineOf(test, 'function testFuzz'), 'pass', 'bug')
  assert.deepEqual(names(await ran()), ['testFuzz_DepositThenWithdraw', 'test_DepositUpdatesBalance', 'test_RevertWhen_WithdrawingTooMuch'])
  await shows(contract, 'error')
  await shot('keys-marks')
  await shows(lineOf(test, 'function invariant_Solvent'), 'play', 'bug')
  step('marks run one test or a contract, save first, and show how it ended')

  // It passes, as every call reverts. That is not the mark of a test that passed.
  const hollow = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Test} from "forge-std/Test.sol";
contract Shut { uint256 n; function put(uint256 x) external { n = x; revert("closed"); } }
contract HollowTest is Test {
    function setUp() public { targetContract(address(new Shut())); }
    function invariant_Nothing() public pure { assertTrue(true); }
}
`
  writeFileSync(join(root, 'test/Hollow.t.sol'), hollow)
  await inPage(() => window.studio.refreshFiles())
  await openAt('test/Hollow.t.sol', 1)
  await press(lineOf(hollow, 'function invariant_Nothing'), 0)
  await page.locator('[data-panel="tests"]').waitFor()
  await inPage(() => window.studio.openPanel('editor'))
  await selected('test/Hollow.t.sol').waitFor()
  await shows(lineOf(hollow, 'function invariant_Nothing'), 'warning', 'bug')
  await shows(lineOf(hollow, 'contract HollowTest'), 'warning')
  await shot('keys-marks-nothing')
  await openAt('test/Vault.t.sol', 1)
  step('a test that tested nothing has a mark of its own')

  // While tests run, the marks do nothing.
  await inPage(async () => (await import('/src/panels/tests-state.ts')).useTests.setState({ running: 'something' }))
  await until(async () => (await marks(deposit)).every((c) => c.includes('edt-off')), 'inactive marks')
  const runs = await inPage(() => window.studio.get().runs.length)
  await press(deposit, 0)
  await press(deposit, 1)
  await page.waitForTimeout(300)
  assert.deepEqual(await inPage(() => [window.studio.get().runs.length, window.studio.get().debugTarget]), [runs, null])
  await inPage(async () => (await import('/src/panels/tests-state.ts')).useTests.setState({ running: null }))
  await shows(deposit, 'error', 'bug')

  const target = () => inPage(() => window.studio.get().debugTarget)
  await press(deposit, 1)
  const first = await until(target, 'the debugger')
  // It has been run, so it is repeated as it was.
  assert.equal(first.opts.matchTest, '^test_DepositUpdatesBalance\\(\\)$')
  assert.equal(first.opts.matchContract, '^VaultTest$')
  assert.equal(first.opts.matchPath, 'test/Vault.t.sol')
  await page.locator('[data-panel="debugger"] .dbg-summary', { hasText: 'test_DepositUpdatesBalance' }).waitFor({ timeout: 90_000 })
  await inPage(() => window.studio.openPanel('editor'))
  await selected('test/Vault.t.sol').waitFor()
  await cursor(revert + 1, 9)
  await page.keyboard.press('Control+Shift+Enter')
  await page.locator('[data-panel="debugger"] .dbg-summary', { hasText: 'test_RevertWhen' }).waitFor({ timeout: 90_000 })
  step('marks and Ctrl+Shift+Enter debug a test; running tests make them inactive')
})
