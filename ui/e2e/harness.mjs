// Runs the real UI in Chromium against the real backend (dev bridge + Foundry), fully isolated:
// random ports, temporary data directory, temporary project.
import { isDeepStrictEqual } from 'node:util'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'

export { assert }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** GitHub's machines have two slow cores for what takes 24 here. A limit only says when to give up. */
const patience = Number(process.env.PATIENCE ?? (process.env.CI ? 5 : 1))
/** Polls until `f` returns something truthy, and returns it. */
export async function until(f, what, ms = 15_000) {
  const end = Date.now() + ms * patience
  for (;;) {
    let problem = ''
    try {
      const v = await f()
      if (v) return v
    } catch (e) {
      problem = `: ${e.message}`
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}${problem}`)
    await sleep(80)
  }
}
/** What is saved follows what is shown a moment later. `read` has to become `wanted`. */
export async function becomes(read, wanted, what) {
  await until(async () => isDeepStrictEqual(await read(), wanted), what).catch(() => {})
  assert.deepEqual(await read(), wanted, what)
}
/** Nothing is wider than `locator` has room for, once charts and the like have followed a new size. */
export async function fits(locator, what) {
  let over
  await until(async () => (over = await locator.evaluate((e) => e.scrollWidth - e.clientWidth)) <= 1, what).catch(() => {})
  assert.ok(over <= 1, `${what}: ${over} px too wide`)
}
/** Text of an element on one line. */
export const flat = async (locator) => (await locator.innerText()).replace(/\s*\n+\s*/g, ' | ')
export const step = (name) => console.log('ok  ', name)
/** Whether the running Anvil has the rules of Glamsterdam, which a release of Foundry will have by default one day. */
export const sinceGlamsterdam = async (rpc) => (await rpc('rpc.call', { method: 'anvil_nodeInfo' })).hardFork === 'Amsterdam'

const ui = join(import.meta.dirname, '..')
const freePort = () => new Promise((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)) }) })
/** Starts a server on a free port. Another suite may take that port first, so a failed start is retried. */
export async function serve(start) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const port = await freePort()
    const proc = start(port)
    servers.add(proc) // so that it ends with the suite, even if another part of that fails
    const url = `http://127.0.0.1:${port}`
    while (proc.exitCode === null) {
      if (await fetch(url).then(() => true, () => false)) return { url, port, proc }
      await sleep(50)
    }
  }
  throw new Error('a server for the test did not start')
}

/** With HARDFORK=amsterdam, every Anvil the app starts has the rules of that upgrade, unless it is told others. */
function foundry(tmp) {
  if (!process.env.HARDFORK) return {}
  // Where the app looks for it, in the same order.
  const places = [join(process.env.FOUNDRY_DIR || join(homedir(), '.foundry'), 'bin'), ...process.env.PATH.split(':')]
  const installed = places.find((d) => existsSync(join(d, 'anvil'))), dir = join(tmp, 'foundry')
  mkdirSync(join(dir, 'bin'), { recursive: true })
  for (const tool of ['forge', 'cast', 'chisel']) symlinkSync(join(installed, tool), join(dir, 'bin', tool))
  writeFileSync(join(dir, 'bin/anvil'), `#!/bin/sh
case " $* " in *--hardfork*|*--version*) ;; *) set -- "--hardfork=${process.env.HARDFORK}" "$@";; esac
exec "${installed}/anvil" "$@"
`, { mode: 0o755 })
  return { FOUNDRY_DIR: dir }
}

const servers = new Set(), folders = new Set()
// `finally` is skipped when the test is ended from outside, and for the other studios of a suite in
// which one has failed.
process.on('exit', () => {
  for (const p of servers) p.kill('SIGTERM')
  // Something may still be written there, so what cannot be removed now is left.
  for (const d of folders) try { rmSync(d, { recursive: true, force: true }) } catch {}
})
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(1))

/**
 * f receives an object with the Playwright `page` and:
 *   rpc(method, params)     call the backend directly
 *   open(panelId)           focus a panel in its usual workspace, returns its locator
 *   crash()                 kill the backend as hard as it can be, and start it again on the same data
 *   project(sample)         create + open + build a sample project, returns its directory
 *   app(fn, arg)            run fn(chain, store, arg) in the page: lib/chain.ts and the store module
 *   node(config)            start Anvil and wait until the page has its accounts, returns its URL
 *   shot(name)              screenshot into $SHOTS, if that is set
 * Console errors and uncaught exceptions fail the run.
 */
export async function withStudio(f, { width = 1480, height = 920, env: extraEnv = {} } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'studio-e2e-'))
  folders.add(tmp)
  const procs = [], tools = foundry(tmp)
  const run = (cmd, args, env, options = {}) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'inherit'], ...options })
    procs.push(p)
    servers.add(p)
    return p
  }
  let browser
  try {
    const backend = (port) => run(join(ui, '../target/debug/studio-devserver'), [], { STUDIO_PORT: String(port), STUDIO_DATA: join(tmp, 'data'), ...tools, ...extraEnv })
    const bridge = await serve(backend)
    const web = await serve((port) => run(join(ui, 'node_modules/.bin/vite'), ['--logLevel', 'silent', '--bypass-lock'], { UI_PORT: String(port), STUDIO_PORT: String(bridge.port) }, { cwd: ui }))
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width, height } })
    page.setDefaultTimeout(15_000 * patience)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.stack ?? e.message))
    // While the backend is dead, the page's web server answers for it with 502, which the backend never does.
    let killed = false
    page.on('console', (m) => m.type() === 'error' && !(killed && m.text().includes('status of 502')) && errors.push(m.text()))
    await page.goto(web.url)
    const rpc = async (method, params = {}) => {
      const r = await (await fetch(`${bridge.url}/rpc`, { method: 'POST', headers: { 'x-studio': '1' }, body: JSON.stringify({ method, params }) })).json()
      if (r.err) throw new Error(`${method}: ${r.err.message}`)
      return r.ok
    }
    // src/main.tsx exposes the store as window.studio.
    const inPage = (fn, arg) => page.evaluate(fn, arg)
    const app = (fn, arg) => inPage(async ([source, arg]) => (0, eval)(`(${source})`)(await import('/src/lib/chain.ts'), window.studio, arg), [String(fn), arg])
    await page.waitForSelector('.dock .panel')
    const crash = async () => {
      killed = true
      await new Promise((r) => { bridge.proc.on('exit', r); bridge.proc.kill('SIGKILL') })
      bridge.proc = backend(bridge.port)
      await until(() => fetch(bridge.url).then(() => true), 'the backend to be back')
    }
    await f({
      page, rpc, inPage, app, crash, dir: tmp,
      node: async (config = {}) => {
        const { url } = await rpc('anvil.start', config)
        await page.waitForFunction((url) => window.studio.get().node.url === url && window.studio.get().accounts.length, url)
        return url
      },
      open: async (id) => { await inPage((id) => window.studio.openPanel(id, window.studio.HOME[id]), id); const l = page.locator(`[data-panel="${id}"]`); await l.waitFor(); return l },
      project: async (sample) => {
        const p = await rpc('project.create', { sample, parent: tmp, name: sample })
        await inPage(async (p) => { await window.studio.adoptProject(p); await window.studio.build() }, p)
        return p.root
      },
      shot: async (name) => { if (process.env.SHOTS) { await sleep(250); await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`) }) } },
    })
    if (errors.length) throw new Error(`Browser errors:\n${[...new Set(errors)].join('\n')}`)
  } catch (e) {
    // What was on screen explains a timeout better than the selector that was waited for.
    const page = browser?.contexts()[0]?.pages()[0]
    const seen = await page?.evaluate(() => JSON.stringify({ focus: window.studio?.get().focusPanel, toasts: window.studio?.get().toasts, text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 1500) })).catch(() => 'the page did not answer')
    if (seen) console.error('On screen when it failed:', seen)
    throw e
  } finally {
    await browser?.close()
    // Wait for each: the backend still has to stop its node and shells, and may be writing to `tmp`.
    await Promise.all(procs.map((p) => p.exitCode !== null || p.signalCode ? null : new Promise((r) => { p.on('exit', r); p.kill('SIGTERM') })))
    rmSync(tmp, { recursive: true, force: true })
    folders.delete(tmp)
  }
}
