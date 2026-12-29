// Drives the packaged AppImage through WebKitWebDriver: proves that the real window, IPC, CSP and
// process handling work, which the Chromium suites cannot. See scripts/test-appimage.sh.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'

const app = process.argv[2]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const alive = (name) => spawnSync('pgrep', ['-x', name]).status === 0
// GitHub's machines are slow. A limit only says when to give up.
const patience = process.env.CI ? 5 : 1
async function until(f, what, ms = 20_000) {
  for (const end = Date.now() + ms * patience; Date.now() < end; await sleep(100)) if (await f()) return
  throw new Error(`timed out waiting for ${what}`)
}

execFileSync('cc', ['-o', '/tmp/xdo', '/xdo.c', '-lX11', '-lXtst'])
const xdo = (...args) => execFileSync('/tmp/xdo', args.map(String), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const shown = (title) => spawnSync('/tmp/xdo', ['geometry', title]).status === 0

const driver = spawn('WebKitWebDriver', ['--port=4444'], {
  stdio: 'inherit',
  // Tauri refuses automation unless asked; these are what tauri-driver sets.
  env: { ...process.env, TAURI_AUTOMATION: 'true', TAURI_WEBVIEW_AUTOMATION: 'true' },
})
const wd = async (method, path, body) => {
  const r = await fetch(`http://127.0.0.1:4444${path}`, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(70_000 * patience) })
  const { value } = await r.json()
  if (value?.error) throw new Error(`${value.error}: ${value.message}`)
  return value
}
/** Starts the app and calls `f` with helpers to drive it. `f` has to end it, too. */
async function session(f) {
  const caps = { alwaysMatch: { 'webkitgtk:browserOptions': { binary: app, args: [] } } }
  const { sessionId } = await wd('POST', '/session', { capabilities: caps })
  const s = `/session/${sessionId}`
  await wd('POST', `${s}/timeouts`, { script: 60_000 * patience })
  const run = async (body) => {
    const r = await wd('POST', `${s}/execute/async`, {
      script: `const done = arguments[0]; (async () => { const patience = ${patience}; ${body} })().then((v) => done({ ok: v ?? null }), (e) => done({ err: String(e?.message ?? e) }))`,
      args: [],
    })
    if (r.err) throw new Error(r.err)
    return r.ok
  }
  const step = async (name, body) => console.log('ok  ', name, JSON.stringify(typeof body === 'string' ? await run(body) : await body()))
  // Captures the X display; WebKitWebDriver's own screenshot command hangs intermittently here.
  const shot = (name) => execFileSync('import', ['-window', 'root', `/shots/${name}.png`], { timeout: 10_000 })
  const xpath = async (value) => Object.values(await wd('POST', `${s}/element`, { using: 'xpath', value }))[0]
  const click = async (value) => wd('POST', `${s}/element/${await xpath(value)}/click`, {})
  const type = (text) => wd('POST', `${s}/actions`, { actions: [{ type: 'key', id: 'k', actions: [...text].flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]) }] })
  const seen = (text) => run(`return document.body.innerText.includes(${JSON.stringify(text)})`)

  await until(() => run('return !!window.studio?.get().ready && !!document.querySelector(".dock .panel")').catch(() => false), 'the UI to start')
  // Each panel in its usual workspace, as somebody who goes there sees it.
  await run('const open = studio.openPanel; studio.openPanel = (id, ws = studio.HOME[id]) => open(id, ws)')
  const visit = (url) => wd('POST', `${s}/url`, { url }).catch((e) => console.log('     navigation:', e.message.slice(0, 120)))
  const execute = (script) => wd('POST', `${s}/execute/async`, { script, args: [] })
  await f({ run, step, shot, click, type, seen, visit, execute })
  await until(() => !alive('foundry-studio'), 'the app to quit')
  await until(() => !alive('anvil') && !alive('WebKitWebProcess'), 'everything it started to stop')
  await wd('DELETE', s).catch(() => {}) // already gone with the window
}
const ANVIL = `await studio.call('anvil.start', {}); while (!studio.get().accounts.length) await new Promise((r) => setTimeout(r, 50)); return studio.get().node.url`

async function everything({ run, step, shot, click, seen }) {
  shot('start')
  await step('toolchain', `const t = await studio.call('toolchain.status'); const missing = t.tools.filter((x) => !x.version); if (missing.length) throw new Error('missing ' + JSON.stringify(missing)); return t.tools.map((x) => x.name + ' ' + x.version + ' ' + x.source)`)
  await step('third-party notices', `const { text } = await studio.call('app.notices'); if (!/webkit2gtk/.test(text)) throw new Error('missing'); return text.split('\\n').length + ' lines'`)
  await step('project + build', async () => {
    // The first build in a new container may have to download the compiler, which takes as long as it takes.
    await run(`window.built = studio.call('project.create', { sample: 'starter', parent: '/tmp', name: 'demo' }).then((p) => studio.adoptProject(p)).then(() => studio.build()).then((ok) => ({ ok }), (e) => ({ e: String(e?.message ?? e) })).then((r) => (window.built = r))`)
    await until(() => run('return !(window.built instanceof Promise)'), 'the first build', 180_000)
    return run(`if (!window.built.ok) throw new Error(window.built.e ?? JSON.stringify(studio.get().toasts)); return studio.get().contracts.length + ' contracts'`)
  })
  await step('forge test', `const r = await studio.call('forge.test', { matchContract: 'VaultTest' }); return Object.keys(r)`)
  await step('anvil', ANVIL)
  await step('events reach the window', `const before = studio.get().head.number; await studio.call('rpc.call', { method: 'anvil_mine', params: ['0x3'] }); for (let i = 0; i < 100 && studio.get().head.number === before; i++) await new Promise((r) => setTimeout(r, 50)); if (studio.get().head.number === before) throw new Error('no chain:head event'); return studio.get().head.number`)
  await step('every panel', `const bad = []; for (const id of Object.keys(studio.HOME)) { studio.openPanel(id); await new Promise((r) => setTimeout(r, 400)); const el = document.querySelector('[data-panel="' + id + '"]'); if (!el || /panel crashed/.test(el.innerText)) bad.push(id + ': ' + el?.innerText.slice(0, 200)) } if (bad.length) throw new Error(bad.join('; ')); return Object.keys(studio.HOME).length`)
  await step('security scan and attack', async () => {
    const panel = '//*[@data-panel="security"]', sides = () => run(`return [...document.querySelectorAll('[data-demo=reentrancy] .sec-side')].map((e) => /Exploited|Held/.exec(e.innerText)?.[0])`)
    await run(`studio.openPanel('security')`)
    await click(`${panel}//button[normalize-space()="Scan"]`)
    await until(() => run(`return !!document.querySelector('[data-panel=security] .stat')`), 'the scan')
    await click(`${panel}//*[@role="tab"][normalize-space()="Exploit demonstrations"]`)
    await click(`${panel}//*[@data-demo="reentrancy"]//button[normalize-space()="Run the attack"]`)
    await until(async () => (await sides()).every(Boolean), 'the attack')
    shot('security')
    const result = await sides()
    if (result.join() !== 'Exploited,Held') throw new Error(result.join())
    return result
  })
  await step('mutation and symbolic testing', `
    const m = await studio.call('forge.mutate', { files: ['src/Vault.sol'] }), n = m.summary
    if (!n.total || n.killed + n.survived !== n.total || !m.lines) throw new Error(JSON.stringify(m).slice(0, 400))
    return [n.killed + ' of ' + n.total + ' caught', 'solvers: ' + ((await studio.call('symbolic.solvers')).map((s) => s.name).join() || 'none')]`)
  await step('audit', `
    const has = async (what, text) => { const t = performance.now(), el = () => document.querySelector('[data-panel=audit]'); while (!el()?.innerText.includes(text)) { if (performance.now() - t > 40000 * patience) throw new Error('no ' + what + ': ' + el()?.innerText.slice(0, 300)); await new Promise((r) => setTimeout(r, 100)) } return el() }
    const press = (el, text) => [...el.querySelectorAll('button')].find((b) => b.innerText.trim() === text).click()
    studio.openPanel('audit'); press(await has('start', 'Start an audit'), 'Start an audit')
    press(await has('scope', 'Select all'), 'Select all'); await has('evidence', 'Reads the contracts')
    const saved = JSON.parse(await studio.call('project.read', { path: 'audit/audit.json' })), vault = (await studio.call('audit.surface')).find((c) => c.name === 'Vault')
    if (saved.scope.join() !== 'src/Vault.sol:Vault' || vault.entries.length !== 2) throw new Error(JSON.stringify([saved, vault]).slice(0, 300))
    return saved.scope`)
  await step('foundations', `
    studio.openPanel('learn')
    const el = () => document.querySelector('[data-panel=learn]'), t = performance.now()
    const has = async (text) => { while (!el()?.innerText.includes(text)) { if (performance.now() - t > 10000 * patience) throw new Error('no ' + text + ': ' + el()?.innerText.slice(0, 300)); await new Promise((r) => setTimeout(r, 50)) } }
    const press = (text) => [...el().querySelectorAll('button')].find((b) => b.innerText.trim().startsWith(text)).click()
    await has('Seed phrases'); press('Seed phrases'); await has('Make a phrase'); press('Make a phrase'); await has('128 of 2,048')
    press('Hashes'); await has('Hash both'); press('Hash both'); await has('131 of 256')
    // cast reads the blob from a file that the app writes, which only the packaged app can show to work.
    press('Blobs'); await has('Send as a blob'); press('Send as a blob'); await has('Read back from the node')
    return '131 of 256 bits, and a blob'`)
  await step('challenge', `
    const check = (stage) => studio.call('challenge.check', { id: 'two-doors', stage }), all = await studio.call('challenge.list')
    await studio.adoptProject(await studio.call('challenge.open', { id: 'two-doors' }))
    const before = [(await check('exploit')).ok, (await check('fix')).ok], s = await studio.call('challenge.solution', { id: 'two-doors' })
    for (const [path, content] of [['test/Exploit.t.sol', s.exploit], ...s.sources.map((f) => [f.path, f.text])]) await studio.call('project.write', { path, content })
    const after = [(await check('exploit')).ok, (await check('fix')).ok]
    if (before.concat(after).join() !== 'false,false,true,true') throw new Error(JSON.stringify([before, after]))
    const script = (stage, script) => studio.call('challenge.check', { id: 'the-courier', stage, script, attempt: { witness: '<secret> 1' } }), fixed = (await studio.call('challenge.solution', { id: 'the-courier' })).sources[0].text
    if (!(await script('exploit')).ok || !(await script('fix', fixed)).ok || (await script('fix', 'OP_1')).ok) throw new Error('the script judge')
    await studio.adoptProject(await studio.call('project.open', { path: '/tmp/demo' })); await studio.build()
    return all.length + ' challenges'`)
  await step('a strange project', async () => {
    execFileSync('cp', ['-r', '/tmp/demo', '/tmp/stranger'])
    await run(`await studio.openProject('/tmp/stranger'); window.asked = studio.build().then((ok) => (window.asked = { ok }))`)
    await until(() => seen('Do you trust this project?'), 'the question')
    shot('trust')
    await click('//*[@role="dialog"]//button[. = "Do not run it"]')
    await until(() => run('return window.asked.ok === false'), 'the refused build to end')
    await run(`await studio.adoptProject(await studio.call('project.open', { path: '/tmp/demo' })); if (!(await studio.build())) throw new Error('the project the app made is not trusted')`)
    return 'asked, refused, not run'
  })
  await step('debug a failing test', `
    await studio.call('project.write', { path: 'test/Loop.t.sol', content: 'pragma solidity ^0.8.20;\\nimport {Test} from "forge-std/Test.sol";\\ncontract LoopTest is Test {\\n function test_L() public { uint256 s; for (uint256 i; i < 12000; i++) s += i;\\n assertEq(s, 1);\\n }\\n}\\n' })
    const t = performance.now(), panel = () => document.querySelector('[data-panel=debugger]')?.innerText ?? ''
    studio.debug({ kind: 'test', name: 'test_L()', labels: {}, opts: { matchContract: '^LoopTest$', matchTest: '^test_L' } })
    while (!panel().includes('Loop.t.sol:5')) { if (performance.now() - t > 25000 * patience) throw new Error(panel().slice(0, 400)); await new Promise((r) => setTimeout(r, 50)) }
    if (!/assertion failed: 71994000 != 1/.test(panel()) || !/steps are left out/.test(panel())) throw new Error(panel().slice(0, 400))
    return Math.round(performance.now() - t) + ' ms for 420,000 steps'`)
  // Foundry runs that test a second time, and is asked for the values on its standard input.
  await step('variables by name', `
    const t = performance.now(), seen = () => document.querySelector('.dbg-vars')?.innerText ?? ''
    while (!/\\b71994000\\b/.test(seen())) { if (performance.now() - t > 30000 * patience) throw new Error(document.querySelector('.dbg-state')?.innerText.slice(0, 500)); await new Promise((r) => setTimeout(r, 50)) }
    return seen().match(/Local, in \\w+/)?.[0] + ', s = 71994000'`)
  // Pressed as on a keyboard: GTK or the page's own menus could keep them for themselves.
  await step('keys of the debugger', async () => {
    const at = () => run(`return document.querySelector('.dbg-scrub .nowrap')?.innerText ?? ''`)
    const press = async (key) => { const before = await at(); xdo('key', key); await until(async () => (await at()) !== before, `${key} to go on from ${before}`, 5000); return at() }
    await run(`studio.debug({ kind: 'test', name: 'short', labels: {}, opts: { matchContract: '^VaultTest$', matchTest: '^test_DepositUpdatesBalance' } })`)
    await until(() => run(`return document.querySelector('.dbg-summary')?.innerText.includes('short') && !!document.querySelector('.dbg-vars') && document.activeElement.classList.contains('dbg')`), 'the debugger to have the focus')
    xdo('focus', 'Foundry Studio')
    const places = [await at()]
    for (const key of ['F10', 'F11', 'ctrl+F10', 'F8']) places.push(await press(key))
    assert.equal(places[4].split(' / ')[0], places[4].split(' / ')[1], 'F8 goes to the end when nothing stops it')
    return places
  })
  // The webview is zoomed, which needs a permission of its own. It has less room then, and 0 brings it back.
  await step('text size', async () => {
    const width = () => run('return innerWidth'), usual = await width()
    xdo('key', 'ctrl+equal')
    await until(async () => (await width()) < usual * 0.95, 'larger text', 5000)
    const large = await width()
    await until(() => run(`return studio.call('store.get', { key: 'settings' }).then((s) => s?.textSize === 110)`), 'the size to be kept', 5000)
    xdo('key', 'ctrl+0')
    await until(async () => (await width()) === usual, 'the usual size', 5000)
    return `${usual} px of room, ${large} at 110 %`
  })
  await step('keys of the editor and the window', async () => {
    const at = () => run(`const a = document.activeElement; return a.closest('[data-panel]')?.dataset.panel ?? a.closest('.rail, .topbar, [role=dialog]')?.className ?? a.tagName`)
    const file = (name) => until(() => run(`return document.querySelector('[data-panel=editor] .edt-tab.on')?.innerText.includes(${JSON.stringify(name)})`), name, 8000)
    const text = () => run(`return document.querySelector('[data-panel=editor] .view-lines').innerText`)
    await run(`studio.set({ workspace: 'develop' }); studio.openFile('src/Vault.sol', 3)`)
    await file('Vault.sol')
    await until(async () => (await at()) === 'editor', 'the keyboard in the editor')
    const before = await text()
    xdo('key', 'ctrl+p')
    await until(() => run(`return document.activeElement.getAttribute('aria-label') === 'File name'`), 'Go to file', 5000)
    xdo('type', 'deploy')
    await until(() => run(`return document.querySelector('#gtf-list li')?.innerText.includes('Deploy.s.sol')`), 'the file in the list', 5000)
    xdo('key', 'Return')
    await file('Deploy.s.sol')
    await until(async () => (await at()) === 'editor', 'the keyboard in the editor again')
    xdo('key', 'alt+Left')
    await file('Vault.sol')
    await until(async () => (await at()) === 'editor', 'the keyboard in the first file')
    xdo('key', 'Escape')
    xdo('key', 'Tab')
    await until(() => run(`return !document.activeElement.closest('.monaco-editor')`), 'Tab to leave the editor', 5000)
    assert.equal(await text(), before, 'nothing was typed into the file')
    const round = []
    for (let i = 0; i < 3; i++) { xdo('key', 'F6'); await sleep(150); round.push(await at()) }
    assert.equal(new Set(round).size, 3, `F6 goes from place to place: ${round}`)
    return round
  })

  // A transaction whose full trace would be hundreds of megabytes, and a loop that never ends.
  await step('huge traces', `
    const rpc = (method, params) => studio.call('rpc.call', { method, params }), [from] = studio.get().accounts
    const mined = async (tx) => { const h = await rpc('eth_sendTransaction', [tx]); for (;;) { const r = await rpc('eth_getTransactionReceipt', [h]); if (r) return r } }
    const { contractAddress: to } = await mined({ from, data: studio.labContract('SumNaive').bytecode })
    const word = (n) => n.toString(16).padStart(64, '0'), n = 400
    const { transactionHash: hash } = await mined({ from, to, data: '0x10b0b5d5' + word(32) + word(n) + Array.from({ length: n }, (_, i) => word(i)).join('') })
    const shown = async (text, t = performance.now()) => { while (!document.querySelector('.dbg-summary')?.innerText.includes(text)) { if (performance.now() - t > 20000 * patience) throw new Error('no ' + text + ': ' + document.querySelector('[data-panel=debugger]').innerText.slice(0, 300)); await new Promise((r) => setTimeout(r, 50)) } return Math.round(performance.now() - t) + ' ms' }
    studio.debug({ kind: 'tx', hash }); const a = await shown('Too large to record memory')
    studio.debug({ kind: 'code', asm: 'loop: @loop JUMP' }); return [a, await shown('out of gas')]`)
  await step('stays responsive', `const t = performance.now(); for (let i = 0; i < 30; i++) await new Promise(requestAnimationFrame); const ms = Math.round(performance.now() - t); if (ms > 3000) throw new Error('30 frames took ' + ms + ' ms'); return ms + ' ms for 30 frames'`)
  for (const id of ['interact', 'debugger', 'node', 'tests', 'learn']) {
    await run(`studio.openPanel('${id}')`)
    await sleep(700)
    shot(id)
  }

  await step('clipboard', async () => {
    await run(`studio.openPanel('cast'); studio.set({ toasts: [] })`)
    await sleep(400)
    await click('//*[@data-panel="cast"]//button[contains(., "Copy command")]')
    await sleep(400)
    assert.deepEqual(await run('return studio.get().toasts.map((t) => t.text)'), [])
    return 'written'
  })
  assert.ok(alive('anvil'))
  execFileSync('pkill', ['-TERM', '-x', 'foundry-studio'])
  console.log('ok   ended by SIGTERM, as on logout')
}

// The native folder chooser, which only exists in the packaged app.
async function dialogs({ run, step, shot, click }) {
  const chosen = '/tmp/pick/naïve projet ünï 中'
  mkdirSync(chosen, { recursive: true })
  const beside = (label, text) => `//label[span[.="${label}"]]/following-sibling::button[normalize-space()="${text}"]`
  const value = (label) => run(`return [...document.querySelectorAll('label')].find((l) => l.firstChild.textContent === ${JSON.stringify(label)}).querySelector('input').value`)
  /** Presses Browse beside `label` and waits for the dialog, which must belong to the main window. */
  const browse = async (label, title) => {
    await click(beside(label, 'Browse'))
    await until(() => shown(title), `the dialog "${title}"`)
    await sleep(700) // for it to read the folder
    assert.equal(xdo('parent', title), 'Foundry Studio')
    xdo('focus', title)
  }
  const gone = async (title) => {
    await until(() => !shown(title), `the dialog "${title}" to close`, 5000).catch((e) => { shot('dialog-stuck'); throw e })
    await sleep(300) // for the answer to reach the page
  }
  /** Presses the dialog's own button. While a completion list is up, the first click only dismisses it. */
  const pressOpen = async (title) => {
    const [x, y, w, h] = xdo('geometry', title).split(' ').map(Number)
    for (let n = 0; n < 2 && shown(title); n++) {
      xdo('click', x + w - 50, y + h - 24)
      await sleep(500)
    }
    await gone(title)
  }
  /** Types a path into the dialog's location bar. */
  const enter = async (path, title) => {
    xdo('key', 'ctrl+l')
    await sleep(300)
    xdo('type', path)
    await sleep(500) // for completion
    await pressOpen(title)
  }
  const create = 'Create in folder', creating = 'Folder to create the project in'
  const open = 'Folder with foundry.toml', opening = 'Open a Foundry project'

  await run(`studio.openPanel('home')`)
  await sleep(500)
  await step('folder dialog: cancel', async () => {
    // The folder of the last project is filled in once the settings have been read.
    await until(() => value(create), 'the default folder')
    const before = await value(create)
    await browse(create, creating)
    shot('dialog')
    xdo('key', 'Escape')
    await gone(creating)
    assert.equal(await value(create), before)
    return 'field unchanged'
  })
  await step('folder dialog: path with spaces and non-ASCII characters', async () => {
    await browse(create, creating)
    await enter(chosen, creating)
    assert.equal(await value(create), chosen)
    return chosen
  })
  await step('folder dialog: opens at the folder already in the field', async () => {
    await browse(create, creating)
    await pressOpen(creating) // nothing selected: the folder being shown
    assert.equal(await value(create), chosen)
    return 'same folder'
  })
  await step('create, then open the chosen project', async () => {
    const root = JSON.stringify(`${chosen}/starter`)
    await click('//button[@aria-label="Create Starter"]')
    await until(() => run(`return studio.get().project?.root === ${root} && studio.get().contracts.length > 0`), 'the sample to build', 90_000)
    await run(`await studio.closeProject(); studio.openPanel('home')`)
    await sleep(500)
    await browse(open, opening)
    await enter(`${chosen}/starter`, opening)
    assert.equal(await value(open), `${chosen}/starter`)
    await click(beside(open, 'Open'))
    await until(() => run(`return studio.get().project?.root === ${root}`), 'the project')
    return 'built and opened'
  })
  await step('folder dialog from Settings', async () => {
    const title = 'Folder containing forge, cast, anvil and chisel'
    await run(`studio.openPanel('settings')`)
    await until(() => run(`return !!document.querySelector('[data-panel=settings] input:not(:disabled)')`), 'the settings')
    await browse('Custom Foundry folder', title)
    xdo('key', 'Escape')
    await gone(title)
    return 'cancelled'
  })
  execFileSync('pkill', ['-TERM', '-x', 'foundry-studio'])
}

/** The page of a plugin view in place of the app itself: Tauri takes its scheme for local. */
async function impostor({ step, visit, execute }) {
  await step('a plugin page in place of the app has no powers', async () => {
    await visit('studio-view://localhost/none/none')
    const ask = (command, args) => execute(`const done = arguments[0]; const t = window.__TAURI_INTERNALS__; if (!t) return done('no ipc'); const late = setTimeout(() => done('no answer'), 4000); t.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)}).then((v) => done('ALLOWED ' + JSON.stringify(v ?? null)), (e) => done('refused ' + JSON.stringify(e)))`)
    const answers = [await ask('rpc', { method: 'toolchain.status', params: {} }), await ask('quit', {}), await ask('pick_file', { title: 'x', start: '', kind: 'x', extension: 'x' })]
    assert.ok(alive('foundry-studio'), 'it could end the app')
    assert.ok(!/ALLOWED [^n]/.test(answers.join()), answers.join())
    return answers
  })
  execFileSync('pkill', ['-TERM', '-x', 'foundry-studio'])
}

async function closing({ run, step, shot, click, type, seen }) {
  await run(ANVIL)
  await step('closing with unsaved edits asks first', async () => {
    await run(`await studio.openProject('/tmp/demo'); studio.openFile('src/Vault.sol')`)
    await until(() => run('return !!document.querySelector("[data-panel=editor] .view-line")'), 'the editor')
    await sleep(500)
    await click('//*[@data-panel="editor"]//*[contains(@class, "view-lines")]')
    await type('zz')
    await until(() => run('return studio.get().unsaved.length === 1'), 'the edit')
    shot('editor')
    xdo('close')
    await until(() => seen('Quit without saving this file?'), 'the question')
    await sleep(300) // to be painted
    shot('unsaved')
    await click('//*[@role="dialog"]//button[. = "Cancel"]')
    await sleep(500)
    assert.ok(alive('foundry-studio') && alive('anvil'), 'Cancel must keep everything running')
    xdo('close')
    await until(() => seen('Quit without saving this file?'), 'the question again')
    await click('//*[@role="dialog"]//button[. = "Discard"]').catch(() => {}) // the session ends with the window
    return 'asked, stayed, then quit'
  })
}

try {
  await sleep(500)
  const only = process.env.ONLY
  for (const [name, f] of Object.entries({ everything, dialogs, impostor, closing })) if (!only || only === name) await session(f)
  console.log('ok   nothing left running')
} finally {
  driver.kill()
}
process.exit(0)
