// A panel opens where you are: beside what you came from if there is room, as it was, with the keyboard in it. One can
// have the whole workspace for a while. And how all that is saved.
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { assert, flat, step, until, withStudio } from './harness.mjs'

const FAILING = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Test} from "forge-std/Test.sol";
import {Vault} from "../src/Vault.sol";
contract BrokenTest is Test {
    Vault vault;
    function setUp() public { vault = new Vault(); }
    function test_Broken() public {
        vm.deal(address(this), 5 ether);
        vault.deposit{value: 2 ether}();
        assertEq(address(vault).balance, 3 ether);
    }
}
`
const LAYOUTS = ['develop', 'observe', 'simulate', 'test', 'bitcoin', 'learn'].map((ws) => `layout-${ws}`)

/** What the suites below share. */
function tools({ page, inPage, rpc }) {
  const panel = (id) => page.locator(`[data-panel="${id}"]`)
  return {
    panel,
    at: () => inPage(() => window.studio.get().workspace),
    here: async (id) => { await inPage((id) => window.studio.openPanel(id), id); await panel(id).waitFor(); return panel(id) },
    go: async (name) => { await page.getByRole('navigation').getByRole('button', { name, exact: true }).click(); await page.waitForTimeout(100) },
    /** The titles in each group of the workspace on screen. */
    groups: () => inPage(() => [...document.querySelectorAll('.dock.on .dv-groupview')].map((g) => [...g.querySelectorAll('.dv-tab')].map((t) => t.innerText.trim()).join(', '))),
    box: (id) => panel(id).boundingBox(),
    /** The panel that has the keyboard, or else the class of what has it. */
    focus: () => inPage(() => { const a = document.activeElement; return a.closest('[data-panel]')?.dataset.panel ?? (a.closest('.rail, .topbar')?.className || a.tagName) }),
    /** The panels in each saved layout. */
    saved: async () => Object.fromEntries(await Promise.all(LAYOUTS.map(async (key) => [key.slice(7), Object.keys((await rpc('store.get', { key }))?.layout.panels ?? {})]))),
    shell: { text: () => flat(panel('terminal').locator('.xterm-rows').first()), type: async (s) => { await panel('terminal').locator('.xterm').first().click(); await page.keyboard.type(`${s}\n`) } },
  }
}

/** How many characters of a line the debugger's source has room for. */
const columns = (d) => d.locator('.dbg-src .code').evaluate((code) => {
  const text = code.querySelector('.code-text'), probe = document.createElement('span')
  probe.textContent = 'x'.repeat(100)
  text.append(probe)
  const wide = probe.getBoundingClientRect().width / 100, before = text.getBoundingClientRect().left - code.getBoundingClientRect().left + code.scrollLeft
  probe.remove()
  return Math.floor((code.clientWidth - before) / wide)
})

/** From a failing test to its code, without leaving the test. */
async function path(studio) {
  const { page, rpc, open, project, shot, inPage } = studio
  const { at, box, focus, go, groups, here, panel } = tools(studio)
  await project('starter')
  await rpc('project.write', { path: 'test/Broken.t.sol', content: FAILING })
  const t = await open('tests')
  await t.getByRole('button', { name: 'Run tests' }).click()
  await t.locator('.tests-row', { hasText: 'test_Broken' }).click({ timeout: 60_000 })
  await t.getByRole('button', { name: 'Debug opcodes' }).click()
  const d = panel('debugger')
  await d.getByRole('button', { name: 'Next line', exact: true }).waitFor({ timeout: 60_000 })
  assert.equal(await at(), 'test')
  const [left, right] = [await box('tests'), await box('debugger')]
  assert.ok(left.x + left.width <= right.x + 1 && Math.abs(left.width - right.width) < 5, `side by side: ${JSON.stringify([left, right])}`)
  await until(async () => (await focus()) === 'debugger', 'the keyboard in the debugger')
  assert.ok((await columns(d)) >= 80, `${await columns(d)} characters beside the tests`)
  const line = () => d.locator('.dbg-source-head .ellipsis').innerText()
  await until(async () => /Broken\.t\.sol:11$/.test(await line()), 'the line that failed')

  await d.getByRole('button', { name: 'Open in editor' }).click()
  await panel('editor').locator('.view-line', { hasText: 'assertEq(address(vault).balance, 3 ether)' }).waitFor()
  assert.equal(await at(), 'test')
  const code = await box('editor')
  assert.ok(code.x === right.x && code.y > (await box('debugger')).y + 300, `the code below the debugger: ${JSON.stringify(code)}`)
  assert.equal((await box('tests')).width, left.width, 'nothing is taken from the tests')
  await until(async () => (await focus()) === 'editor', 'the keyboard in the editor')
  await until(async () => { const [d, l] = [await box('debugger'), await panel('debugger').locator('.code-line.active').first().boundingBox()]; return l.y > d.y && l.y + l.height < code.y }, 'the line still in sight in the smaller debugger')
  await shot('docks-path')
  step('a failing test, its debugger and its code side by side in Test')

  // Another one from the debugger joins the code. One from the tests joins a guest, too.
  await d.click({ position: { x: 5, y: 5 } })
  await here('storage')
  assert.deepEqual(await groups(), ['Tests, Gas, Coverage, Security, Audit', 'EVM debugger', 'Editor, Storage'])
  await t.click({ position: { x: 300, y: 5 } })
  await here('settings')
  assert.deepEqual(await groups(), ['Tests, Gas, Coverage, Security, Audit', 'EVM debugger, Settings', 'Editor, Storage'])
  await here('gas')
  assert.deepEqual(await groups(), ['Tests, Gas, Coverage, Security, Audit', 'EVM debugger, Settings', 'Editor, Storage'], 'what is there already comes to the front')
  step('further panels join those groups')

  // Settings have no place in a layout. At home they are a tab, and take no room from the editor.
  await inPage(() => window.studio.openPanel('settings', 'develop'))
  assert.match((await groups()).find((g) => g.includes('Settings')), /^Dashboard, .*Settings$/)
  await go('Test')

  // They are gone from where they were, and come back to their neighbours.
  await go('Develop')
  assert.deepEqual(await groups(), ['Explorer', 'Dashboard, Architecture, Settings', 'Problems & output, Terminal, Chisel REPL', 'Contracts, Cast, Docs'])
  await panel('explorer').locator('.exp-row', { hasText: 'Vault.sol' }).click()
  await panel('editor').locator('.edt-tab', { hasText: 'Vault.sol' }).waitFor()
  assert.deepEqual(await groups(), ['Explorer', 'Dashboard, Architecture, Settings, Editor', 'Problems & output, Terminal, Chisel REPL', 'Contracts, Cast, Docs'])
  await go('Test')
  assert.deepEqual(await groups(), ['Tests, Gas, Coverage, Security, Audit', 'EVM debugger', 'Storage'])
  step('a panel leaves the place it had, and goes back to its neighbours')

  // From a narrow side panel there is no room beside it, but in the middle.
  await go('Develop')
  await panel('interact').click({ position: { x: 100, y: 5 } })
  await here('transaction')
  assert.deepEqual((await groups())[1], 'Dashboard, Architecture, Settings, Editor, Transaction')
  await inPage(() => window.studio.openPanel('transaction', 'observe'))
  assert.equal(await at(), 'observe')
  assert.deepEqual(await groups(), ['Blocks', 'Compare, Bytecode, Notebook, Transaction'])
  step('without room beside it, a panel goes where the most room is')
}

/** The debugger has room for a line of code wherever it opens, and any panel can have the workspace to itself. */
async function room(studio) {
  const { page, inPage, project, rpc, shot } = studio
  const { box, focus, go, groups, here, panel, shell } = tools(studio)
  await project('starter')
  await rpc('project.write', { path: 'test/Broken.t.sol', content: FAILING })
  await inPage(() => window.studio.openFile('test/Broken.t.sol', 11))
  const e = panel('editor'), d = panel('debugger')
  await e.locator('.view-line', { hasText: 'assertEq' }).click()
  await page.keyboard.press('Control+Shift+Enter')
  await until(async () => (await d.locator('.code-line.active').count()) && (await focus()) === 'debugger', 'the debugger', 60_000)
  // Beside the editor it would show 41.
  assert.equal((await groups())[1], 'Dashboard, Editor, Architecture, EVM debugger')
  // Nor is it halved by what is opened from there.
  await here('compare')
  assert.equal((await groups())[1], 'Dashboard, Editor, Architecture, EVM debugger, Compare')
  await here('debugger')
  const few = await columns(d)
  assert.ok(few >= 80, `${few} characters in Develop`)

  // By line, opcodes step back and the stack is a tab. It is beside them in the other view, where another tab shows then.
  const tabs = () => d.locator('.dbg-state [role=tab]').allInnerTexts()
  assert.equal(await d.locator('.dbg-ops').count(), 0)
  await d.getByRole('tab', { name: 'Stack', exact: true }).click()
  await d.locator('.dbg-item').first().waitFor()
  assert.equal(await d.locator('.dbg-explain').evaluate((x) => x.offsetHeight), 1, 'the sentence about the opcode is only read aloud')
  assert.match(await d.locator('.dbg-explain').textContent(), /^Line 11: assertEq\(address\(vault\)\.balance, 3 ether\);$/)
  await d.getByRole('tab', { name: 'Opcodes', exact: true }).click()
  await d.locator('.dbg-ops').waitFor()
  assert.ok(!(await tabs()).includes('Stack') && (await d.locator('.dbg-item').count()) > 0)
  assert.equal(await d.locator('.dbg-state [role=tab][aria-selected=true]').filter({ hasText: 'Variables' }).count(), 1)
  assert.match(await d.locator('.dbg-explain').innerText(), /^(JUMP|CALL|STATICCALL|REVERT)/)
  await d.getByRole('tab', { name: 'Lines', exact: true }).click()
  assert.ok((await tabs()).includes('Stack'))
  await d.locator('.dbg').focus()
  step('the debugger shows 80 characters beside tests and in Develop, with opcodes and stack one tab away')

  const onScreen = () => inPage(() => [...document.querySelectorAll('.dock.on .dv-groupview')].filter((g) => g.offsetWidth && g.offsetHeight && getComputedStyle(g).visibility === 'visible').map((g) => `${g.querySelector('.dv-active-tab').innerText.trim()} ${g.offsetWidth}x${g.offsetHeight}`).join(', '))
  const kept = () => rpc('store.get', { key: 'layout-develop' })
  const beside = await onScreen()
  assert.equal(beside.split(', ').length, 4)
  // What is behind it has no size, and Tab does not get there.
  const behind = () => inPage(() => [...document.querySelectorAll('.dock.on .dv-groupview')].filter((g) => !g.offsetWidth || !g.offsetHeight).every((g) => getComputedStyle(g).visibility === 'hidden'))
  const alone = async (title, what) => until(async () => new RegExp(`^${title} 1412x\\d+$`).test(await onScreen()) && (await behind()), `${title} alone ${what}`)
  const back = async (what) => { await until(async () => (await onScreen()) === beside, `all as they were ${what}`).catch(() => {}); assert.equal(await onScreen(), beside, what) }

  // By key, where the keyboard stays and goes round without what is behind.
  const line = () => d.locator('.code-line.active .code-no').innerText()
  await page.keyboard.press('Control+Shift+M')
  await alone('EVM debugger', 'by key')
  const many = await columns(d)
  assert.ok(many >= 120, `${many} characters of ${1412} pixels`)
  assert.equal(await focus(), 'debugger')
  // The first goes to where the line begins that failed.
  await page.keyboard.press('Control+F10')
  await page.keyboard.press('Control+F10')
  await until(async () => (await line()) === '10', 'the keys of the debugger')
  const round = []
  for (let i = 0; i < 3; i++) { await page.keyboard.press('F6'); round.push(await focus()) }
  assert.deepEqual(round, ['rail', 'topbar', 'debugger'])
  await shot('docks-filled')
  // It is saved as if all were there, and once.
  await page.waitForTimeout(1200)
  const saved = await kept()
  assert.ok(saved.layout.panels.debugger && !saved.layout.grid.maximizedNode, 'the layout')
  await page.waitForTimeout(1900)
  assert.equal((await kept()).at, saved.at, 'nothing has changed since')
  await alone('EVM debugger', 'after it was saved')
  await page.keyboard.press('Control+Shift+M')
  await back('by key')
  step('a panel fills its workspace by key, and the others come back as they were')

  // By the button of its group, whose panel has the keyboard then, by two presses on a tab, and by command.
  const button = (name) => page.locator('.dock.on').getByRole('button', { name, exact: true })
  await button('Fill the workspace with Explorer').click()
  await alone('Explorer', 'by button')
  assert.equal(await focus(), 'explorer')
  assert.equal(await button('Show the other panels again').getAttribute('aria-pressed'), 'true')
  await button('Show the other panels again').click()
  await back('by button')
  const tab = (title) => page.locator('.dock.on .dv-tab', { hasText: title })
  await tab('EVM debugger').dblclick()
  await alone('EVM debugger', 'by its tab')
  await tab('EVM debugger').dblclick()
  await back('by its tab')
  const command = async (text) => { await page.keyboard.press('Control+k'); await page.getByPlaceholder('Type a command or panel name').fill(text); await page.keyboard.press('Enter') }
  await command('fill the workspace')
  await alone('EVM debugger', 'by command')
  await command('show the other')
  await back('by command')
  // A shell sees nothing of the key, and keeps its lines while it has no room.
  await here('terminal')
  await until(async () => (await shell.text()).trim(), 'a prompt')
  await page.keyboard.type('echo "one $((40+2)) line that is wider than what a hidden shell would have"\n')
  await until(async () => (await shell.text()).includes('one 42 line'), 'its answer')
  await page.keyboard.press('Control+Shift+M')
  await alone('Terminal', 'by key')
  await page.keyboard.press('Control+Shift+M')
  await here('debugger')
  // Its own new size makes a shell write its prompt again. To be hidden does not.
  await page.waitForTimeout(500)
  const said = await shell.text()
  await page.keyboard.press('Control+Shift+M')
  await alone('EVM debugger', 'again')
  await page.waitForTimeout(500)
  await page.keyboard.press('Control+Shift+M')
  await page.waitForTimeout(500)
  assert.equal(await shell.text(), said)
  step('the same by button, tab and command, and from a shell')

  // Whatever is opened or chosen behind it ends it, and so does a reset. What is a tab of the same group does not.
  await page.keyboard.press('Control+Shift+M')
  await here('editor')
  await alone('Editor', 'as a tab of the same group')
  await here('problems')
  assert.equal((await onScreen()).split(', ').length, 4)
  // What is hidden meanwhile stays at its place, such as a page read halfway.
  const docs = await here('docs'), read = docs.locator('.docs-body')
  await docs.getByRole('checkbox').uncheck()
  await docs.getByRole('combobox').selectOption('opcode-reference')
  await read.evaluate((el) => el.scrollTo(0, 700))
  await here('debugger')
  await page.keyboard.press('Control+Shift+M')
  await alone('EVM debugger', 'over a page')
  await page.waitForTimeout(300)
  await page.keyboard.press('Control+Shift+M')
  await until(async () => (await read.evaluate((el) => el.scrollTop)) === 700, 'the page where it was')
  await page.keyboard.press('Control+Shift+M')
  await command('reset develop')
  await until(async () => (await groups()).join(' | ') === 'Explorer | Dashboard, Editor, Architecture | Problems & output, Terminal, Chisel REPL | Contracts, Cast, Docs' && (await onScreen()).split(', ').length === 4, 'all of them after a reset')
  // The app ends while a panel that has just come from elsewhere fills the workspace.
  await go('Observe')
  await here('debugger')
  await page.waitForTimeout(1200)
  await go('Develop')
  await here('debugger')
  await page.keyboard.press('Control+Shift+M')
  await alone('EVM debugger', 'before the app ends')
  await page.waitForTimeout(1200)
  await page.reload()
  await page.waitForSelector('.dock .panel')
  await go('Develop')
  await until(async () => (await onScreen()).split(', ').length === 4, 'all of them after a restart')
  assert.match((await groups()).join(), /EVM debugger/, 'where it was')

  // A guest finds its place as if all were there. One group has nothing to fill.
  await go('Test')
  assert.equal(await button(/^(Fill|Show the other)/).count(), 0)
  await page.keyboard.press('Control+Shift+M')
  await here('tests')
  await here('storage')
  await panel('tests').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+Shift+M')
  await alone('Tests', 'before a guest comes')
  await here('problems')
  assert.deepEqual(await groups(), ['Tests, Gas, Coverage, Security, Audit', 'Storage, Problems & output'])
  const [left, right] = [await box('tests'), await box('problems')]
  assert.ok(Math.abs(left.width - right.width) < 5 && right.width > 600, JSON.stringify([left, right]))
  step('opening a panel behind it, or the app, brings the others back')
}

/** Nothing that runs or was typed is lost when a panel moves. */
async function moves(studio) {
  const { page, open, project, node, inPage, app, rpc } = studio
  const { here, go, panel, shell, focus } = tools(studio)
  await project('starter')
  await node()

  // A shell with a variable, unsaved text with a cursor, the debugger at a step, a form, a page read halfway.
  await open('terminal')
  await until(async () => (await shell.text()).trim(), 'a prompt')
  await until(async () => (await focus()) === 'terminal', 'the keyboard in the terminal')
  await page.keyboard.type('kept=four$((40+4)); clear\n')

  await inPage(() => window.studio.openFile('src/Vault.sol', 3))
  const e = panel('editor')
  await e.locator('.view-line').first().waitFor()
  await until(async () => (await focus()) === 'editor', 'the keyboard in the editor')
  await page.keyboard.press('End')
  await page.keyboard.type(' // not saved')
  const cursor = () => inPage(async () => { const { monaco } = await import('/src/panels/editor-monaco.ts'); const p = monaco.editor.getEditors()[0].getPosition(); return `${p.lineNumber}:${p.column}` })
  const place = await cursor()

  const hash = await app(async (c, s) => (await c.deploy(s.labContract('Layout'))).receipt.transactionHash)
  await inPage((hash) => window.studio.debug({ kind: 'tx', hash }), hash)
  const d = panel('debugger')
  await d.getByLabel('Step', { exact: true }).waitFor({ timeout: 30_000 })
  await d.getByLabel('Step', { exact: true }).fill('57')

  await (await open('cast')).getByRole('textbox').first().fill('typed and kept')
  const docs = await open('docs')
  await docs.getByRole('checkbox').uncheck() // or it turns to the page of each panel that is opened
  await docs.getByRole('combobox').selectOption('opcode-reference')
  const read = docs.locator('.docs-body')
  await read.evaluate((el) => el.scrollTo(0, 700))
  await open('chain')
  const same = async (where) => {
    await here('terminal')
    await until(async () => (await focus()) === 'terminal', `the keyboard in the terminal in ${where}`)
    await page.keyboard.type(`echo "${where} $kept"\n`)
    await until(async () => (await shell.text()).includes(`${where} four44`), `the same shell in ${where}`)
    await until(() => panel('terminal').locator('.term-host').evaluate((e) => { const free = e.clientHeight - e.querySelector('.xterm-rows').clientHeight; return free >= 0 && free < 40 }), `the shell to fill its place in ${where}`)
    await here('editor')
    await e.locator('.view-line', { hasText: '// not saved' }).waitFor()
    assert.equal(await cursor(), place, `the cursor in ${where}`)
    assert.ok((await e.locator('.monaco-editor').first().boundingBox()).height > 100, `the size of the editor in ${where}`)
    await here('debugger')
    assert.equal(await d.getByLabel('Step', { exact: true }).inputValue(), '57', `the step in ${where}`)
    await until(async () => (await focus()) === 'debugger', `the keyboard in the debugger in ${where}`)
    assert.equal(await (await here('cast')).getByRole('textbox').first().inputValue(), 'typed and kept')
    await here('docs')
    await until(async () => (await read.evaluate((el) => el.scrollTop)) === 700, `the page where it was in ${where}`)
  }
  await go('Learn')
  await same('Learn')
  await go('Simulate')
  await same('Simulate')
  await go('Develop')
  await same('Develop')
  // One of each, wherever it is.
  assert.deepEqual(await inPage(() => { const all = [...document.querySelectorAll('.dv-tab')].map((t) => t.textContent); return all.filter((t, i) => all.indexOf(t) !== i) }), [])
  step('a shell, unsaved text, a step, a form and a page move between workspaces and back')

  // Nor by a reset, of the workspace they are in or of their own.
  await go('Learn')
  await here('terminal')
  await here('editor')
  const reset = async (name) => {
    await page.keyboard.press('Control+Shift+P')
    await page.getByPlaceholder('Type a command or panel name').fill(`reset ${name}`)
    await page.keyboard.press('Enter')
  }
  await reset('learn')
  await until(async () => (await tools(studio).groups()).join() === 'Experiments, Challenges, Consensus model', 'only its own panels in Learn')
  await go('Develop')
  assert.equal((await tools(studio).groups()).join(' | '), 'Explorer | Dashboard, Architecture, EVM debugger, Editor | Problems & output, Chisel REPL, Terminal | Contracts, Cast, Docs')
  await go('Learn')
  await here('terminal')
  await reset('develop')
  await until(async () => (await tools(studio).at()) === 'develop', 'the workspace that was reset')
  assert.equal((await tools(studio).groups()).join(' | '), 'Explorer | Dashboard, Editor, Architecture | Problems & output, Terminal, Chisel REPL | Contracts, Cast, Docs')
  await same('reset')
  step('resetting a layout brings its panels home, and ends none')

  // The frame of a plugin view starts anew when it moves.
  const { data_dir } = await rpc('toolchain.status')
  cpSync(new URL('../../examples/plugins/hello-studio', import.meta.url), join(data_dir, 'plugins/hello-studio'), { recursive: true })
  const views = await open('plugins')
  await views.getByRole('button', { name: 'Reload' }).click()
  await views.getByRole('button', { name: 'Enable…' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Enable plugin' }).click()
  await views.getByRole('button', { name: 'Start this view' }).click()
  const row = views.frameLocator('iframe').locator('tbody tr', { hasText: 'Bob' })
  await row.waitFor()
  await go('Learn')
  await here('plugins')
  await row.waitFor()
  await page.waitForTimeout(1700)
  assert.equal(await views.getByText('This view is not running').count(), 0)
  step('a plugin view starts again by itself')
}

/** Layouts on disk: across a restart, from before panels could move, and two that disagree. */
async function layouts(studio) {
  const { page, rpc, inPage } = studio
  const { go, groups, here, saved, at, panel } = tools(studio)
  await go('Learn')
  await here('problems')
  await go('Observe')
  await panel('chain').click({ position: { x: 5, y: 5 } })
  await here('gas')
  const expected = { Learn: ['Experiments, Challenges, Consensus model', 'Problems & output'], Observe: ['Blocks', 'Transaction, EVM debugger, Compare, Storage, Bytecode, Notebook, Gas'] }
  assert.deepEqual(await groups(), expected.Observe)
  const once = async () => { const all = Object.values(await saved()).flat(); return new Set(all).size === all.length }
  await until(async () => (await once()) && (await saved()).observe.includes('gas') && (await saved()).test.length, 'the layouts to be saved')
  assert.ok(!(await saved()).test.includes('gas') && !(await saved()).develop.includes('problems'))
  const before = await saved()
  await page.waitForTimeout(1000)
  await page.reload()
  await page.waitForSelector('.dock .panel')
  for (const [ws, titles] of Object.entries(expected)) { await go(ws); assert.deepEqual(await groups(), titles, ws) }
  await go('Test')
  assert.deepEqual(await groups(), ['Tests, Coverage, Security, Audit'])
  step('panels are where they were after a restart, and in one layout only')

  // The app ended between the two saves: the later one is right.
  const store = async (f) => {
    await page.waitForTimeout(1000)
    await page.goto('about:blank')
    await f()
    await page.goBack()
    await page.waitForSelector('.dock .panel')
  }
  const test = await rpc('store.get', { key: 'layout-test' })
  await go('Test')
  await here('gas')
  await until(async () => (await saved()).test.includes('gas'), 'the move to be saved')
  const [now, stale] = [await rpc('store.get', { key: 'layout-test' }), before]
  assert.ok(stale.observe.includes('gas') && now.at > test.at)
  await store(async () => {
    const observe = await rpc('store.get', { key: 'layout-observe' })
    const old = JSON.parse(JSON.stringify(observe).replace('"views":["transaction"', '"views":["gas","transaction"'))
    old.layout.panels.gas = now.layout.panels.gas
    await rpc('store.set', { key: 'layout-observe', value: { ...old, at: now.at - 5000 } })
  })
  await go('Observe')
  assert.ok(!(await groups()).join().includes('Gas'))
  await go('Test')
  assert.match((await groups()).join(), /Gas/)
  assert.ok((await (await here('gas')).innerText()).trim(), 'the panel is drawn')
  step('of two layouts that claim a panel, the later one has it')

  // As version 0.1 saved them: without a time, each panel at home, one of them closed and one dragged aside.
  await store(async () => {
    for (const key of LAYOUTS) await rpc('store.set', { key, value: null })
    await rpc('store.set', { key: 'layout-test', value: OLD_TEST })
  })
  await go('Test')
  assert.deepEqual(await groups(), ['Tests, Coverage, Audit', 'Gas'])
  assert.ok(Math.abs((await panel('gas').boundingBox()).width - 412) < 3, 'its width')
  await go('Develop')
  assert.deepEqual(await groups(), ['Explorer', 'Dashboard, Editor, Architecture', 'Problems & output, Terminal, Chisel REPL', 'Contracts, Cast, Docs'])
  step('a layout of the version before loads as it was')

  // Every panel of a workspace elsewhere, and some of them.
  await go('Learn')
  for (const id of ['learn', 'challenges', 'consensus']) { await inPage(() => window.studio.set({ workspace: 'bitcoin' })); await here(id) }
  await go('Learn')
  await page.getByText('No panel is open here').waitFor()
  await page.getByRole('button', { name: 'Bring them back' }).click()
  await until(async () => (await groups()).join() === 'Experiments, Challenges, Consensus model', 'its panels')
  assert.equal(await page.getByText('No panel is open here').count(), 0)
  assert.equal(await at(), 'learn')
  // Closed ones are not elsewhere: the dock has them again.
  await inPage(() => window.studio.openPanel('learn', 'bitcoin'))
  await go('Learn')
  for (const title of ['Challenges', 'Consensus model']) {
    const tab = page.locator('.dock.on .dv-tab', { hasText: title })
    await tab.click()
    await tab.locator('.dv-default-tab-action').click()
  }
  await page.getByText('No panel is open here').waitFor()
  await go('Test')
  await go('Learn')
  assert.deepEqual(await groups(), ['Challenges, Consensus model'])
  step('a workspace without panels is laid out again, without those that are elsewhere')
}
const OLD_TEST = {
  version: 2,
  known: ['home', 'explorer', 'editor', 'problems', 'terminal', 'chisel', 'docs', 'settings', 'interact', 'cast', 'architecture', 'chain', 'transaction', 'debugger', 'compare', 'notebook', 'storage', 'opcodes', 'node', 'defi', 'tests', 'gas', 'coverage', 'security', 'audit', 'learn', 'challenges', 'consensus', 'networks', 'bitcoin', 'btc-build', 'btc-script', 'btc-locks', 'plugins'],
  layout: {
    grid: {
      root: { type: 'branch', size: 856, data: [
        { type: 'leaf', size: 1000, data: { views: ['tests', 'coverage', 'audit'], activeView: 'coverage', id: '1' } },
        { type: 'leaf', size: 412, data: { views: ['gas'], activeView: 'gas', id: '2' } },
      ] },
      width: 1412, height: 856, orientation: 'HORIZONTAL',
    },
    panels: Object.fromEntries(Object.entries({ tests: 'Tests', coverage: 'Coverage', audit: 'Audit', gas: 'Gas' }).map(([id, title]) => [id, { id, contentComponent: id, title }])),
    activeGroup: '1',
  },
}

/** The keyboard follows what is opened, and F6 goes round. */
async function keyboard(studio) {
  const { page, inPage } = studio
  const { box, focus, go, groups, here, panel, shell } = tools(studio)
  const palette = async (text) => { await page.keyboard.press('Control+k'); await page.getByPlaceholder('Type a command or panel name').fill(text); await page.keyboard.press('Enter') }
  await go('Learn')
  await palette('open tests')
  await panel('tests').getByText('No project open').waitFor()
  assert.equal(await focus(), 'tests')
  await page.keyboard.press('Tab')
  assert.equal(await inPage(() => document.activeElement.textContent), 'Choose a project')
  await page.keyboard.press('Enter')
  assert.equal(await inPage(() => window.studio.get().workspace), 'develop')
  await until(async () => (await focus()) === 'home', 'the keyboard in the dashboard')
  step('what is opened has the keyboard, and Tab goes on from there')

  await go('Develop')
  await panel('explorer').click({ position: { x: 5, y: 5 } })
  const round = []
  for (let i = 0; i < 6; i++) { await page.keyboard.press('F6'); round.push(await focus()) }
  assert.deepEqual(round, ['home', 'problems', 'interact', 'rail', 'topbar', 'explorer'])
  for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+F6')
  assert.equal(await focus(), 'rail')
  assert.equal(await inPage(() => document.activeElement.textContent), 'Develop')
  await here('terminal')
  await until(async () => (await shell.text()).trim(), 'a prompt')
  await until(async () => (await inPage(() => document.activeElement.className)).includes('xterm'), 'the keyboard in the shell')
  await page.keyboard.press('F6')
  assert.equal(await focus(), 'interact')
  await page.keyboard.press('Shift+F6')
  assert.ok((await inPage(() => document.activeElement.className)).includes('xterm'))
  // Dialogs keep it.
  await page.keyboard.press('Control+Shift+P')
  await page.keyboard.press('F6')
  assert.equal(await inPage(() => Boolean(document.activeElement.closest('[role=dialog]'))), true)
  await page.keyboard.press('Escape')
  step('F6 goes round the panels, the rail and the top bar, also from a terminal')

  await go('Test')
  await page.setViewportSize({ width: 1060, height: 800 })
  await here('tests')
  await here('debugger')
  assert.deepEqual(await groups(), ['Gas, Coverage, Security, Audit, Tests, EVM debugger'])
  await go('Observe')
  await panel('chain').click({ position: { x: 5, y: 5 } })
  await here('settings')
  assert.deepEqual(await groups(), ['Blocks, Settings', 'Transaction, Compare, Storage, Bytecode, Notebook'])
  assert.ok((await box('settings')).width > 900)
  step('in a narrow window a panel becomes a tab')
}

await Promise.all([withStudio(path), withStudio(moves)])
await Promise.all([withStudio(layouts), withStudio(keyboard), withStudio(room)])
