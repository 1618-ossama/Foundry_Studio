// Code intelligence in the editor, against the real `forge lsp`. Expected positions and counts are
// worked out from the sample's sources, not read off the screen.
import { mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, sleep, step, until, withStudio } from './harness.mjs'

/** Language servers running in `root`. */
const servers = (root) => readdirSync('/proc').filter((pid) => {
  try {
    return /forge\0lsp\0/.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8')) && readlinkSync(`/proc/${pid}/cwd`) === root
  } catch {
    return false
  }
}).map(Number)

/** 1-based line and column of the `nth` place `needle` appears, plus `into` characters. */
function where(text, needle, into = 0, nth = 0) {
  let i = -1
  for (let n = 0; n <= nth; n++) i = text.indexOf(needle, i + 1)
  assert.ok(i >= 0, `${needle} is in the file`)
  i += into
  const before = text.slice(0, i).split('\n')
  return { line: before.length, column: before.at(-1).length + 1 }
}

function helpers({ page, inPage }) {
  const ed = page.locator('[data-panel="editor"]')
  const openAt = async (path, line = 1) => {
    await inPage(([p, l]) => window.studio.openFile(p, l), [path, line])
    await ed.getByRole('tab', { selected: true }).and(ed.getByTitle(path, { exact: true })).waitFor({ timeout: 30_000 }) // the first one also loads the editor
    // Getting to the line takes the focus once more, also if the editor had it already.
    await until(() => inPage(async () => !(await import('/src/panels/editor-state.ts')).useEditor.getState().goto), 'the line')
    await page.waitForFunction(() => document.activeElement?.closest('.monaco-editor'))
  }
  /** Puts the cursor there through Go to Line. */
  const cursor = async ({ line, column }) => {
    await ed.locator('.monaco-editor').first().locator('textarea, .native-edit-context').first().focus()
    await page.keyboard.press('Control+g')
    const input = page.locator('.quick-input-widget input')
    await input.waitFor()
    await input.fill(`:${line}:${column}`)
    await page.keyboard.press('Enter')
    await input.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.activeElement?.closest('.monaco-editor') && !document.activeElement.closest('.quick-input-widget'))
    await sleep(300) // the quick input lets go of Enter a moment after it hands the focus back
  }
  /** Where the cursor is, from the editor's own state. */
  const position = () => inPage(async () => {
    const { useEditor } = await import('/src/panels/editor-state.ts')
    const { monaco } = await import('/src/panels/editor-monaco.ts')
    const e = monaco.editor.getEditors()[0]
    return { path: useEditor.getState().active, line: e.getPosition()?.lineNumber, column: e.getPosition()?.column }
  })
  const value = (path) => inPage(async (path) => (await import('/src/panels/editor-state.ts')).tabAt(path)?.model.getValue(), path)
  const markers = (path) => inPage(async (path) => {
    const { tabAt } = await import('/src/panels/editor-state.ts')
    const { monaco } = await import('/src/panels/editor-monaco.ts')
    return monaco.editor.getModelMarkers({ owner: 'solar', resource: tabAt(path).model.uri }).map((m) => [m.startLineNumber, m.message])
  }, path)
  const at = (path, line, column) => until(async () => {
    const p = await position()
    return p.path === path && p.line === line && p.column >= column && p
  }, `the cursor at ${path}:${line}:${column}`)
  /** The middle of the cursor on screen. Its element blinks, so the editor is asked instead. */
  const spot = () => inPage(async () => {
    const e = (await import('/src/panels/editor-monaco.ts')).monaco.editor.getEditors()[0]
    const p = e.getScrolledVisiblePosition(e.getPosition())
    const box = e.getDomNode().getBoundingClientRect()
    return { x: box.x + p.left + 1, y: box.y + p.top + p.height / 2 }
  })
  /** Rests the mouse on the word at the cursor. Ctrl+K belongs to the command palette. */
  const hover = async () => {
    const { x, y } = await spot()
    await page.mouse.move(x + 30, y + 60)
    await page.mouse.move(x, y)
  }
  const ready = () => ed.getByRole('button', { name: 'Outline' }).waitFor({ timeout: 30_000 })
  return { ed, openAt, cursor, value, markers, at, spot, hover, ready }
}

async function intelligence(t) {
  const { page, project, rpc, inPage, shot } = t
  const { ed, openAt, cursor, value, markers, at, spot, hover, ready } = helpers(t)
  const root = await project('starter')
  const disk = (path) => readFileSync(join(root, path), 'utf8')
  const vault = disk('src/Vault.sol')
  const test = disk('test/Vault.t.sol')
  assert.deepEqual(servers(root), [], 'no server before a Solidity file is opened')

  await openAt('test/Vault.t.sol')
  await ready()
  assert.equal(servers(root).length, 1)

  // F12 into another file, then Ctrl+click into a dependency.
  const declared = where(vault, 'function deposit', 'function '.length)
  await cursor(where(test, 'vault.deposit', 'vault.de'.length))
  await page.keyboard.press('F12')
  await at('src/Vault.sol', declared.line, declared.column)
  await openAt('test/Vault.t.sol')
  await cursor(where(test, 'is Test', 'is Te'.length))
  const { x, y } = await spot()
  await page.keyboard.down('Control')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.up()
  await page.keyboard.up('Control')
  const lib = where(disk('lib/forge-std/src/Test.sol'), 'abstract contract Test ', 'abstract contract '.length)
  await at('lib/forge-std/src/Test.sol', lib.line, lib.column)
  step('go to definition: F12 across files, Ctrl+click into lib/')

  await openAt('src/Vault.sol')
  await cursor(where(vault, 'balanceOf[msg.sender]', 2))
  await hover()
  await ed.locator('.monaco-hover', { hasText: 'mapping(address account => uint256) public balanceOf' }).waitFor()
  await page.mouse.move(0, 0)

  // Unsaved text is what the server sees: two new lines move the declaration, and a mistake shows up
  // while nothing has been written or built.
  await cursor({ line: 1, column: 1 })
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await openAt('test/Vault.t.sol')
  await cursor(where(test, 'vault.deposit', 'vault.de'.length))
  await page.keyboard.press('F12')
  await at('src/Vault.sol', declared.line + 2, declared.column)
  const total = where(vault, 'totalDeposits += msg.value', 'totalDeposits += '.length)
  await cursor({ line: total.line + 2, column: total.column })
  await page.keyboard.type('nothing + ')
  await until(async () => (await markers('src/Vault.sol')).some(([line, m]) => line === total.line + 2 && m.includes('nothing')), 'the live diagnostic')
  await ed.locator('.squiggly-error').first().waitFor()
  assert.equal(disk('src/Vault.sol'), vault)
  assert.equal(await inPage(() => window.studio.get().diagnostics.length && window.studio.get().diagnostics.some((d) => d.severity === 'error')) || false, false)
  await shot('lsp-diagnostic')
  for (let i = 0; i < 'nothing + '.length; i++) await page.keyboard.press('Backspace')
  await cursor({ line: 1, column: 1 })
  await page.keyboard.press('Delete')
  await page.keyboard.press('Delete')
  await until(async () => (await markers('src/Vault.sol')).length === 0, 'the diagnostic to clear')
  assert.equal(await value('src/Vault.sol'), vault)
  step('hover, unsaved buffers, live diagnostics')

  // `vault.deposit` is called three times in Vault.t.sol and twice in VaultProperties.t.sol.
  await cursor(declared)
  await page.keyboard.press('Shift+F12')
  await ed.locator('.peekview-title', { hasText: 'References (6)' }).waitFor()
  await shot('lsp-references')
  await page.keyboard.press('Escape')
  await ed.locator('.peekview-widget').waitFor({ state: 'detached' })

  await ed.getByRole('button', { name: 'Outline' }).click()
  const quick = page.locator('.quick-input-widget')
  await quick.getByText('InsufficientBalance').first().waitFor()
  await quick.locator('input').fill('@total')
  await quick.getByText('totalDeposits').waitFor()
  await quick.locator('input').fill('@withdraw')
  await shot('lsp-outline')
  await page.keyboard.press('Enter')
  const withdraw = where(vault, 'function withdraw', 'function '.length)
  await at('src/Vault.sol', withdraw.line, 1)
  step('find references, document outline')

  // Completion after a dot, on a new line in withdraw().
  const before = 'if (!ok) revert TransferFailed();'
  await cursor(where(vault, before, before.length))
  await page.keyboard.press('Enter')
  await page.keyboard.type('msg.')
  const suggest = ed.locator('.suggest-widget')
  await suggest.getByText('sender', { exact: true }).waitFor()
  await suggest.getByText('value', { exact: true }).waitFor()
  await shot('lsp-completion')
  await page.keyboard.press('Escape')
  await until(async () => {
    if ((await value('src/Vault.sol')) === vault) return true
    await page.keyboard.press('Control+z')
  }, 'the line to be undone')
  step('completion')

  // Rename a state variable used in three files. A character outside the BMP in front of one use
  // checks that columns are counted the way the server counts them.
  const marked = vault.replace('        totalDeposits += msg.value;', '        /* é😀 */ totalDeposits += msg.value;')
  await inPage(async (text) => {
    const { tabAt } = await import('/src/panels/editor-state.ts')
    const m = tabAt('src/Vault.sol').model
    m.pushEditOperations([], [{ range: m.getFullModelRange(), text }], () => null)
  }, marked)
  const dialog = page.getByRole('dialog')
  const rename = async () => {
    await openAt('src/Vault.sol')
    await cursor(where(vault, 'totalDeposits', 2))
    await page.keyboard.press('F2')
    const input = ed.locator('.rename-input')
    await input.waitFor()
    await input.fill('sum')
    await page.keyboard.press('Enter')
    await dialog.getByText('5 places in 3 files').waitFor()
  }
  await rename()
  await dialog.getByText('uint256 public sum;').waitFor()
  await shot('lsp-rename')
  await page.setViewportSize({ width: 700, height: 920 })
  await shot('lsp-rename-narrow')
  await page.setViewportSize({ width: 1480, height: 920 })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  assert.equal(await value('src/Vault.sol'), marked)

  const renamed = marked.replaceAll('totalDeposits', 'sum')
  await rename()
  await dialog.getByRole('button', { name: 'Apply without saving' }).click()
  await until(async () => (await value('src/Vault.sol')) === renamed, 'the edits in the buffer')
  assert.ok((await value('test/VaultProperties.t.sol')).includes('vault.sum()'))
  assert.equal(disk('src/Vault.sol'), vault, 'nothing written yet')
  assert.equal(disk('test/Vault.t.sol'), test)
  await openAt('src/Vault.sol')
  await page.keyboard.press('Control+z')
  await until(async () => (await value('src/Vault.sol')) === marked, 'one undo to take back the file’s edits')
  await page.keyboard.press('Control+y')
  await until(async () => (await value('src/Vault.sol')) === renamed, 'redo')
  await page.keyboard.press('Control+z')
  for (const path of ['test/Vault.t.sol', 'test/VaultProperties.t.sol']) {
    await openAt(path)
    await page.keyboard.press('Control+z')
    await until(async () => (await value(path)) === disk(path), `undo in ${path}`)
  }

  await rename()
  await dialog.getByRole('button', { name: 'Apply and save' }).click()
  await until(() => disk('src/Vault.sol') === renamed && disk('test/Vault.t.sol') === test.replace('vault.totalDeposits()', 'vault.sum()') && disk('test/VaultProperties.t.sol').includes('vault.sum()'), 'the rename on disk')
  await until(async () => {
    const s = await inPage(() => ({ building: window.studio.get().building, abi: window.studio.get().contracts.find((c) => c.name === 'Vault')?.abi.map((f) => f.name) }))
    return !s.building && s.abi?.includes('sum')
  }, 'the renamed contract to build', 60_000)

  // Dependencies are not renamed.
  await openAt('test/Vault.t.sol')
  await cursor(where(test, 'vm.deal', 'vm.de'.length))
  await page.keyboard.press('F2')
  await ed.getByText('would modify dependency files').waitFor()
  await page.keyboard.press('Escape')
  step('rename: preview, cancel, undo per file, save, build; dependencies refused')

  // A file that appears on disk is picked up.
  await rpc('project.write', { path: 'src/Caller.sol', content: 'pragma solidity ^0.8.20;\nimport {Vault} from "./Vault.sol";\ncontract Caller {\n    function go(Vault v) external {\n        v.deposit();\n    }\n}\n' })
  await inPage(() => window.studio.refreshFiles())
  await sleep(900)
  await openAt('src/Vault.sol')
  await cursor(declared)
  await page.keyboard.press('Shift+F12')
  await ed.locator('.peekview-title', { hasText: 'References (7)' }).waitFor()
  await page.keyboard.press('Escape')
  step('files changed on disk are read again')

  // The server dies: once it comes back by itself, twice in a minute it is reported.
  const [first] = servers(root)
  process.kill(first, 'SIGKILL')
  const second = await until(() => servers(root).find((p) => p !== first), 'a new server')
  await ready()
  process.kill(second, 'SIGKILL')
  await ed.getByText('No code intelligence').waitFor()
  assert.deepEqual(servers(root), [])
  await shot('lsp-failed')
  await page.setViewportSize({ width: 700, height: 920 })
  await shot('lsp-failed-narrow')
  await page.setViewportSize({ width: 1480, height: 920 })
  await ed.getByRole('button', { name: 'Restart' }).click()
  await ready()
  await cursor(where(vault.replaceAll('totalDeposits', 'sum'), 'balanceOf[msg.sender]', 2))
  await hover()
  await ed.locator('.monaco-hover', { hasText: 'public balanceOf' }).waitFor()
  await page.keyboard.press('Escape')
  step('a dying server is restarted once, then reported with a way back')

  await inPage(() => window.studio.closeProject())
  await until(() => servers(root).length === 0, 'the server to end with the project')
  await ed.getByText('No project open').waitFor()
  step('closing the project ends the server')
}

/** No forge: the editor still edits and saves, and says what is missing. */
async function without(t) {
  const { page, rpc, inPage, dir } = t
  const { ed, openAt, value } = helpers(t)
  const p = await rpc('project.create', { sample: 'starter', parent: dir, name: 'plain' })
  await inPage((p) => window.studio.adoptProject(p), p)
  await openAt('src/Vault.sol')
  await ed.getByText('No code intelligence').waitFor()
  assert.match(await ed.getByRole('button', { name: 'Restart' }).getAttribute('title'), /forge.*not found/)
  assert.equal(await ed.getByRole('button', { name: 'Outline' }).count(), 0)
  await page.keyboard.type('// still editable')
  await page.keyboard.press('F12')
  assert.ok((await value('src/Vault.sol')).startsWith('// still editable'))
  await page.keyboard.press('Control+s')
  await until(() => readFileSync(join(p.root, 'src/Vault.sol'), 'utf8').startsWith('// still editable'), 'the save')
  step('without forge: editing works and the editor says what is missing')
}

const empty = mkdtempSync(join(tmpdir(), 'studio-no-foundry-'))
await Promise.all([
  withStudio(intelligence),
  withStudio(without, { env: { HOME: empty, PATH: '/usr/bin:/bin', FOUNDRY_DIR: `${empty}/foundry` } }),
]).finally(() => rmSync(empty, { recursive: true, force: true }))
