// Explorer, editor, problems, dashboard, terminals, settings, plugins, docs; and a machine without Foundry.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, flat, step, until, withStudio } from './harness.mjs'

async function files({ page, open, inPage, rpc, dir }) {
  const ex = await open('explorer')
  const ed = page.locator('[data-panel="editor"]')
  const dialog = page.getByRole('dialog')
  const file = (path) => ex.getByTitle(path, { exact: true })
  const active = () => ed.locator('.edt-tab.on')
  await ex.getByRole('button', { name: 'New project' }).click()
  await page.getByLabel('Project name').fill('shop')
  await page.getByLabel('Parent directory').fill(dir)
  await page.getByRole('button', { name: 'Create project' }).click()
  await file('src').waitFor()
  await until(() => inPage(() => window.studio.get().contracts.length > 0 && !window.studio.get().building), 'the first build', 60_000)
  const on = (path) => `${dir}/shop/${path}`
  step('new project from a sample')

  // Files whose names begin with a dot are there for whoever looks into a project.
  writeFileSync(on('.env'), 'PLAIN_NOTE=only-in-dot-env\n')
  writeFileSync(on('.solhint.json'), '{}\n')
  mkdirSync(on('.git'), { recursive: true })
  // The packages of a Python environment, as Slither needs one.
  mkdirSync(on('.venv/lib'), { recursive: true })
  for (let n = 0; n < 1200; n++) writeFileSync(on(`.venv/lib/package${n}.py`), '')
  await ex.getByRole('button', { name: 'Refresh files' }).click()
  await file('.solhint.json').waitFor()
  const look = (path) => file(path).evaluate((el) => ({ color: getComputedStyle(el).color, room: el.getBoundingClientRect().width, left: el.getBoundingClientRect().left }))
  const [dotFile, plain] = [await look('.env'), await look('foundry.toml')]
  assert.notEqual(dotFile.color, plain.color, 'muted')
  assert.deepEqual([dotFile.room, dotFile.left], [plain.room, plain.left], 'with as much room for its name as any other')
  assert.equal(await file('.git').count(), 0)
  assert.equal(await ed.getByTitle('.env', { exact: true }).count(), 0, 'not opened by itself')
  await ex.getByRole('button', { name: 'Search in files' }).click()
  await ex.getByRole('textbox', { name: 'Search in files' }).fill('only-in-dot-env')
  await ex.getByText('No matches').waitFor()
  await ex.getByRole('button', { name: 'Search in files' }).click()
  await file('.env').click()
  await ed.locator('.view-line', { hasText: 'only-in-dot-env' }).waitFor()
  await file('.venv').click()
  await ex.getByText('Too many files to list').waitFor()
  await file('.venv').click()
  assert.equal(await ex.getByText('Too many files to list').count(), 0)
  step('dot files are listed, muted, and stay out of search results')

  // Break a line, save, follow the problem back, fix it.
  await file('src/Vault.sol').click()
  const line = ed.locator('.view-line', { hasText: 'totalDeposits += msg.value;' })
  await line.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' oops one two')
  await active().locator('.edt-dot').waitFor()
  await page.keyboard.press('Control+s')
  const failing = () => inPage(() => window.studio.get().diagnostics.some((d) => d.severity === 'error'))
  await until(failing, 'the error')
  assert.ok(readFileSync(on('src/Vault.sol'), 'utf8').includes('msg.value; oops one two'))
  const problems = await open('problems')
  await problems.locator('.prb-list button').first().click()
  await ed.locator('.squiggly-error').first().waitFor()
  await ed.locator('.view-line', { hasText: 'oops one two' }).click()
  await page.keyboard.press('End')
  for (let i = 0; i < ' oops one two'.length; i++) await page.keyboard.press('Backspace')
  await ed.getByRole('button', { name: 'Format' }).click()
  await until(async () => !(await failing()) && !(await inPage(() => window.studio.get().building)), 'the fix')
  step('edit, save, see the error, fix, format')

  await ex.getByRole('button', { name: 'Search in files' }).click()
  await ex.getByRole('textbox', { name: 'Search in files' }).fill('withdraw(')
  await ex.locator('.exp-hit').first().waitFor()
  await ex.locator('.exp-hit').last().click()
  await active().getByText('Vault.t.sol').waitFor()
  await ex.getByRole('button', { name: 'Search in files' }).click()

  // Create, refuse to overwrite, rename the folder of an open unsaved file, conflict on disk, delete.
  const create = async (path) => {
    await ex.getByRole('button', { name: 'New file' }).click()
    await page.getByLabel('Path in project').fill(path)
    await page.keyboard.press('Enter')
  }
  await create('src/Vault.sol')
  await dialog.getByText('already exists').waitFor()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await create('src/a/N.sol')
  await active().getByText('N.sol').waitFor()
  await until(() => page.evaluate(() => !!document.activeElement?.closest('.monaco-editor')), 'focus in the editor')
  await page.keyboard.type('// mine')
  await file('src/a').hover()
  await ex.getByRole('button', { name: 'Rename a', exact: true }).click()
  await page.getByLabel('New path').fill('src/b')
  await page.keyboard.press('Enter')
  await active().getByTitle('src/b/N.sol').waitFor()
  assert.equal(await active().locator('.edt-dot').count(), 1, 'renaming keeps unsaved text')
  writeFileSync(on('src/b/N.sol'), '// theirs\n')
  await ex.getByRole('button', { name: 'Refresh files' }).click()
  await ed.getByText('changed on disk while you had unsaved edits').waitFor()
  await page.keyboard.press('Control+s')
  await page.waitForTimeout(400)
  assert.equal(readFileSync(on('src/b/N.sol'), 'utf8'), '// theirs\n', 'saving must not overwrite the other version unasked')
  await ed.getByRole('button', { name: 'Overwrite with mine' }).click()
  await until(() => readFileSync(on('src/b/N.sol'), 'utf8').includes('// mine'), 'my version on disk')
  writeFileSync(on('src/b/N.sol'), '// changed again\n')
  await ex.getByRole('button', { name: 'Refresh files' }).click()
  await ed.locator('.view-line', { hasText: 'changed again' }).waitFor()
  await file('src/b/N.sol').focus()
  await page.keyboard.press('Delete')
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await file('src/b/N.sol').waitFor({ state: 'detached' })
  assert.equal(await ed.getByTitle('src/b/N.sol').count(), 0)
  step('search, create, rename, conflicts, delete')

  await inPage(() => void window.studio.call('tool.run', { tool: 'anvil', args: ['--port', '0'] }).catch(() => {}))
  await problems.getByRole('tab', { name: /Output/ }).click()
  await problems.getByText('Listening on').waitFor()
  await problems.locator('.prb-head').getByRole('button', { name: 'Cancel' }).click()
  await problems.locator('.prb-jobs').getByText('Cancelled').waitFor()
  await rpc('anvil.start', {})
  await problems.getByRole('tab', { name: 'Node log' }).click()
  await problems.getByLabel('Filter node log').fill('Listening')
  await problems.locator('.prb-stream').getByText('Listening on').waitFor()

  await ex.getByRole('button', { name: 'Close project' }).click()
  await ex.getByRole('button', { name: 'Open folder' }).click()
  await page.getByLabel('Project folder').fill('/nonexistent')
  await page.keyboard.press('Enter')
  await dialog.getByText('does not exist').waitFor()
  await dialog.locator('.exp-recent button').first().click()
  await dialog.getByRole('button', { name: 'Open', exact: true }).click()
  await file('foundry.toml').waitFor()
  step('job output and cancel, node log, reopening')

}

async function shell({ page, rpc, open, inPage, dir }) {
  // Tabs that were never opened must not run anything.
  const started = []
  page.on('request', (r) => { const m = r.postData()?.match(/"method":"(pty\.open|toolchain\.status)"/); if (m) started.push(m[1]) })
  await page.reload()
  await until(() => started.includes('toolchain.status'), 'the dashboard to load')
  await page.waitForTimeout(800)
  assert.ok(!started.includes('pty.open'), 'a shell was started for a hidden tab')
  const home = await open('home')
  await until(async () => /^\/.+/.test(await home.getByLabel('Create in folder').inputValue()), 'a folder to be suggested')
  await home.getByLabel('Create in folder').fill(dir)
  await home.getByRole('button', { name: 'Create Starter' }).click()
  await home.getByText('Close project').waitFor()
  await home.getByRole('button', { name: 'Interact with Vault' }).waitFor({ timeout: 60_000 })
  await rpc('anvil.start', {})
  const hash = await inPage(async () => {
    const s = window.studio
    while (!s.get().accounts.length) await new Promise((r) => setTimeout(r, 50))
    const [from, to] = s.get().accounts
    return s.call('rpc.call', { method: 'eth_sendTransaction', params: [{ from, to, value: '0x1' }] })
  })
  await home.locator('.home-txs button').click()
  await until(() => inPage((h) => window.studio.get().selectedTx === h, hash), 'the transaction to open')
  step('dashboard')

  const term = await open('terminal')
  const type = async (text) => { await term.locator('.xterm:visible').click(); await page.keyboard.type(`${text}\n`) }
  await until(async () => (await term.locator('.xterm-rows').first().innerText()).trim(), 'a prompt')
  await type('forge --version; pwd; echo rpc=$ETH_RPC_URL')
  await until(async () => /Commit SHA[\s\S]*\/starter[\s\S]*rpc=http:\/\/127\.0\.0\.1/.test(await term.locator('.xterm-rows').first().innerText()), 'forge, the project folder and the RPC URL')
  await type('exit 3')
  await term.getByText('Process exited with code 3.').waitFor()
  await term.getByRole('button', { name: 'Restart' }).click()
  await term.getByRole('button', { name: 'New shell' }).click()
  await term.getByRole('button', { name: 'Close shell 2' }).click()
  step('terminal: environment, exit, restart, tabs')

  const ch = await open('chisel')
  await ch.getByText('Welcome to Chisel').waitFor({ timeout: 30_000 })
  await ch.getByRole('button', { name: /Variable and sum/ }).click()
  await ch.getByText('Decimal: 42').waitFor({ timeout: 40_000 })
  step('chisel')

  const { data_dir } = await rpc('toolchain.status')
  const plugin = (name, content) => { mkdirSync(`${data_dir}/plugins/${name}`, { recursive: true }); writeFileSync(`${data_dir}/plugins/${name}/plugin.json`, content) }
  plugin('hello', readFileSync(new URL('../../examples/plugins/hello-studio/plugin.json', import.meta.url), 'utf8'))
  plugin('broken', '{')
  plugin('markup', JSON.stringify({ name: 'Markup', lessons: [{ id: 'm', topic: 'Plugins', title: 'Markup lesson', summary: 's', steps: [{ title: 't', text: '<img src=x onerror="window.pwned=1"> [<img src=x onerror="window.pwned=1">](javascript:window.pwned=1) **bold**' }] }] }))
  const set = await open('settings')
  for (let n = 0; n < 2; n++) {
    await set.getByRole('button', { name: 'Enable…' }).first().click()
    await page.getByRole('dialog').getByRole('button', { name: 'Enable plugin' }).click()
    await until(async () => (await set.getByText('Enabled', { exact: true }).count()) === n + 1, 'the plugin to be enabled')
  }
  await set.getByRole('button', { name: /^Run / }).first().click()
  await set.getByText('Succeeded').waitFor()
  await set.getByText('Failed to load').waitFor()
  await set.getByLabel('Custom Foundry folder').fill('/nonexistent')
  await set.getByRole('button', { name: 'Save and recheck' }).click()
  await set.getByText('Custom folder unused').waitFor()
  await until(async () => (await rpc('store.get', { key: 'settings' })).foundryDir === '/nonexistent', 'the setting to be stored')
  const learn = await open('learn')
  await learn.locator('.learn-nav button', { hasText: 'Markup lesson' }).click()
  await learn.locator('.md strong', { hasText: 'bold' }).waitFor()
  assert.equal(await learn.locator('.md img').count(), 0, 'plugin text must not become markup')
  assert.equal(await inPage(() => window.pwned), undefined)
  step('settings, plugins, and plugin text that tries to be HTML')

  await open('cast')
  const docs = await open('docs')
  await docs.getByLabel('Search documentation').fill('prank')
  await docs.getByRole('heading', { name: 'Cheatcodes' }).waitFor()
  await docs.getByLabel('Search documentation').fill('')
  // Pages link to each other, and to headings of their own.
  await inPage(() => window.studio.openPanel('plugins'))
  await open('docs')
  await docs.getByRole('heading', { name: 'Plugin views', exact: true }).waitFor()
  await docs.getByRole('link', { name: 'Writing plugins' }).click()
  await docs.getByRole('heading', { name: 'Writing plugins', exact: true }).waitFor()
  assert.equal(await docs.getByText('learn-types.ts').evaluate((el) => Boolean(el.closest('a, .link'))), false, 'a link to a file is text here')
  await docs.getByRole('link', { name: 'Trace decoders' }).press('Enter')
  await until(async () => (await docs.locator('.docs-body').evaluate((el) => el.scrollTop)) > 500, 'the heading further down')
  await docs.getByRole('combobox').selectOption('opcode-reference')
  await docs.getByLabel('Filter opcodes').fill('TLOAD')
  await docs.getByText('Reads transient storage').waitFor()
  step('docs')
}

/** A folder of the user's with one tool of another release in it. */
async function chosen({ page, open, dir, shot }) {
  mkdirSync(`${dir}/old`)
  writeFileSync(`${dir}/old/forge`, '#!/bin/sh\necho "forge Version: 0.3.0"\n', { mode: 0o755 })
  const set = await open('settings')
  await set.getByText('Toolchain').first().waitFor()
  assert.equal(await set.getByText('different releases').count(), 0)
  await set.getByLabel('Custom Foundry folder').fill(`${dir}/old`)
  await set.getByRole('button', { name: 'Save and recheck' }).click()
  await set.getByText(/The tools are of different releases: forge 0\.3\.0; cast, anvil, chisel \d+\.\d+\.\d+/).waitFor()
  await shot('settings-mixed')
  const term = await open('terminal')
  await until(async () => (await term.locator('.xterm-rows').first().innerText()).trim(), 'a prompt')
  await term.locator('.xterm:visible').click()
  await page.keyboard.type('command -v forge cast; forge --version\n')
  await until(async () => (await term.locator('.xterm-rows').first().innerText()).replace(/\s/g, '').includes(`${dir}/old/forge`) && /Version: 0\.3\.0/.test(await term.locator('.xterm-rows').first().innerText()), 'the chosen forge in the terminal')
  step('tools of different releases are pointed out, and the terminal uses the chosen ones')
}

/** No Foundry anywhere: everything must say so and lead to Settings, not break. */
async function bare({ page, open, inPage, dir }) {
  const home = await open('home')
  await home.getByText('forge, cast, anvil, chisel').waitFor()
  await page.locator('.topbar').getByRole('button', { name: 'Start Anvil' }).click()
  await page.locator('.toast', { hasText: '`anvil` was not found' }).waitFor()
  await (await open('chisel')).getByText('Chisel is not installed').waitFor()
  // A project opens for reading. That it cannot be built is no "No errors".
  mkdirSync(join(dir, 'mine/src'), { recursive: true })
  writeFileSync(join(dir, 'mine/foundry.toml'), '[profile.default]\n')
  writeFileSync(join(dir, 'mine/src/A.sol'), 'contract A {}\n')
  await inPage((p) => window.studio.openProject(p), join(dir, 'mine'))
  const status = page.locator('.statusbar .build-status'), problems = await open('problems')
  await until(async () => (await status.innerText()) === 'Not built yet', 'the state before any build')
  await inPage(() => window.studio.openFile('src/A.sol'))
  const ed = await open('editor')
  await ed.locator('.view-line').first().click()
  await page.keyboard.type('// saved\n')
  await page.keyboard.press('Control+s')
  await problems.getByText(/The build failed at \d\d:\d\d: `forge` was not found/).waitFor()
  assert.equal(await status.innerText(), 'Build failed')
  assert.equal(await page.getByText('you have not said that you trust').count(), 0)
  await problems.getByRole('button', { name: 'Open Settings' }).waitFor()
  await inPage(() => window.studio.closeProject())
  await home.getByRole('button', { name: 'Set up in Settings' }).click().catch(async () => { await open('home'); await home.getByRole('button', { name: 'Set up in Settings' }).click() })
  const set = page.locator('[data-panel="settings"]')
  await set.getByText('Install Foundry', { exact: true }).waitFor()
  assert.equal(await set.getByText('Not found', { exact: true }).count(), 4)
  assert.equal(await set.getByRole('button', { name: 'Update Foundry' }).count(), 0)
  await (await open('terminal')).locator('.xterm').waitFor()
  step('without Foundry: explained everywhere, nothing breaks')
}

const empty = mkdtempSync(join(tmpdir(), 'studio-no-foundry-'))
await Promise.all([
  withStudio(files),
  withStudio(shell),
  // A plain shell, whose start-up files do not change PATH once more.
  withStudio(chosen, { env: { SHELL: '/bin/sh' } }),
  withStudio(bare, { env: { HOME: empty, PATH: '/usr/bin:/bin', FOUNDRY_DIR: `${empty}/foundry`, SHELL: '/bin/sh' } }),
]).finally(() => rmSync(empty, { recursive: true, force: true }))
