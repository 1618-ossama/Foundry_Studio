// The extra chains, the bridge with what goes wrong on it, and the gossip model. Balances are worked
// out from the 1,000 COIN Alice starts with and the amounts sent.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, flat, sleep, step, until, withStudio } from './harness.mjs'

/** Anvils started with exactly this chain id. */
const anvils = (chainId) => {
  try {
    return execFileSync('pgrep', ['-f', `anvil .*--chain-id=${chainId}( |$)`]).toString().trim().split('\n')
  } catch {
    return []
  }
}

async function bridge({ page, rpc, open, shot }) {
  const n = await open('networks')
  const press = (name) => n.getByRole('button', { name, exact: true }).click()
  const idle = async () => {
    await page.waitForTimeout(100)
    await page.waitForFunction(() => !document.querySelector('[data-panel="networks"] .toolbar .badge'), null, { timeout: 40_000 })
  }
  const act = async (name) => { await press(name); await idle() }
  const text = (id) => n.getByTestId(id).innerText()
  const books = async (want, what) => {
    const read = async () => Promise.all(['alice-A', 'total-A', 'alice-B', 'total-B'].map(async (id) => Number((await text(id)).split(' ')[0].replace(/,/g, ''))))
    await until(async () => String(await read()) === String(want), `${what}: ${want}`)
  }
  const messages = n.getByTestId('message')
  const log = () => flat(n.getByTestId('log').locator('li').first())
  const setUp = async (name) => { await press(name); await n.getByTestId('alice-A').waitFor({ timeout: 40_000 }); await idle(); await books([1000, 0, 0, 0], 'a fresh bridge') }

  await n.getByText('No extra chains are running').waitFor()
  await shot('networks-empty')
  await setUp('Set up bridge')
  const chains = await rpc('networks.status')
  assert.deepEqual(chains.map((c) => [c.name, c.chainId]), [['Chain A', 31338], ['Chain B', 31339]])
  assert.equal((await rpc('anvil.status')).running, false, 'the main node is not used')
  // The graph measures its boxes before it shows them.
  await until(async () => /Chain A .*Chain B .*Relayer/s.test(await flat(n.getByTestId('canvas'))), 'both chains and the relayer in the graph')
  step('two chains and a bridge from one click')

  await act('Lock on A')
  await books([900, 100, 0, 0], 'locked')
  await n.getByText('0 of 2 blocks on top').waitFor()
  await press('Relayer step')
  await page.getByText(/Nothing can move/).waitFor()
  for (let i = 0; i < 2; i++) await act('Mine a block on Chain A')
  await act('Relayer step')
  assert.match(await log(), /signed by 3 validators/)
  await n.getByText('Signed, not delivered').waitFor()
  await n.getByTestId('canvas').scrollIntoViewIfNeeded()
  await n.locator('.fill > .grow').evaluate((e) => (e.scrollTop = 0))
  await shot('networks-in-flight')
  await act('Relayer step')
  await books([900, 100, 100, 100], 'minted')
  assert.match(await messages.first().innerText(), /Lock of 100 #0\s+Delivered/)
  assert.match(await text('backing'), /Backed/)
  step('lock, wait for confirmations, sign, mint')

  await act('Deliver again')
  assert.match(await log(), /Blocked .*rejected with AlreadyProcessed/)
  await act('Alter amount')
  assert.match(await log(), /Blocked .*changes 100 to 1,000: rejected with (BadSignature|NotEnoughSignatures)/)
  await act('Invent a lock')
  assert.match(await log(), /Blocked .*invents a lock of 500: rejected with NotEnoughSignatures/)
  await books([900, 100, 100, 100], 'nothing changed')
  step('a replay and a lying relayer are refused')

  await n.getByLabel('Refuse a message a second time').click()
  await idle()
  await act('Deliver again')
  await books([900, 100, 200, 200], 'minted twice')
  await n.getByText('Paid out 2 times').waitFor()
  assert.match(await text('backing'), /100 wCOIN have nothing behind them/)
  await shot('networks-replayed')
  await setUp('Redeploy bridge')
  await n.getByLabel('Require two validator signatures').click()
  await idle()
  await act('Invent a lock')
  await books([1000, 0, 500, 500], 'minted out of nothing')
  assert.match(await text('backing'), /500 wCOIN have nothing behind them/)
  step('without the checks: paid twice, and minted from nothing')

  await setUp('Redeploy bridge')
  await n.getByLabel('Blocks validators wait for').selectOption('0')
  await act('Lock on A')
  await act('Relayer step')
  await act('Relayer step')
  await act('Burn on B')
  // 40 burned on B and not yet released on A is still covered.
  await books([900, 100, 60, 60], 'burned')
  assert.match(await text('backing'), /Backed/)
  await n.getByLabel('Automate').check()
  await books([940, 60, 60, 60], 'released by the automated relayer')
  await n.getByLabel('Automate').uncheck()
  await idle()
  step('burn and release, relayed automatically')

  await n.getByLabel('Amount (COIN)').fill('50')
  await act('Lock on A')
  await act('Relayer step')
  await act('Relayer step')
  await books([890, 110, 110, 110], 'minted again')
  await act('Reorg chain A')
  await books([940, 60, 110, 110], 'the lock is gone, the tokens are not')
  assert.match(await text('backing'), /50 wCOIN have nothing behind them/)
  await n.getByText('Paid out, not on the source chain').waitFor()
  await shot('networks-reorg')
  await n.getByLabel('Blocks validators wait for').selectOption('2')
  await n.getByLabel('Amount (COIN)').fill('10')
  await act('Lock on A')
  await act('Reorg chain A')
  await n.getByText('Reorged away, never signed').waitFor()
  await press('Relayer step')
  await page.getByText(/Nothing can move/).first().waitFor()
  await books([940, 60, 110, 110], 'never minted')
  await n.getByLabel('Blocks to drop').first().fill('500')
  assert.ok(await n.getByRole('button', { name: 'Reorg chain A' }).isDisabled(), 'not past the deployment')
  step('a reorg after the mint breaks the books; waiting for confirmations prevents it')

  await page.setViewportSize({ width: 700, height: 920 })
  await shot('networks-narrow')
  assert.ok(await n.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), 'no sideways scroll')
  await page.setViewportSize({ width: 1480, height: 920 })

  await press('Stop Chain B')
  await n.getByText('Chain B of the bridge was stopped').waitFor()
  await press('Add chain')
  await until(async () => (await rpc('networks.status')).length === 2, 'the added chain')
  await press('Stop all')
  await n.getByText('The bridge is gone').waitFor()
  assert.deepEqual(await rpc('networks.status'), [])
  step('stopping chains')

  await press('Just add a chain')
  await n.getByRole('tab', { name: 'Gossip model' }).click()
  await n.getByText('This is a model, not a measurement').waitFor()
  // 14 nodes with 3 peers each: 21 links, 42 sends less the 13 not echoed back, 13 of them needed.
  assert.match(await flat(n.locator('.stats')), /Copies sent \| 29 \| 16 of them redundant/)
  const everyone = await flat(n.locator('.stats'))
  await n.getByRole('slider', { name: 'Time since sending' }).fill('0')
  await n.getByText('Time since sending: 0 ms, 1 of 14 nodes have it').waitFor()
  await shot('networks-gossip')
  await n.getByLabel('Seed').fill('2')
  assert.notEqual(await flat(n.locator('.stats')), everyone)
  await n.getByLabel('Seed').fill('1')
  assert.equal(await flat(n.locator('.stats')), everyone, 'the same seed gives the same network')
  await page.setViewportSize({ width: 700, height: 920 })
  await shot('networks-gossip-narrow')
  step('gossip model: redundant copies, time, seed')
}

/** `kill` and logout must take the extra chains along, like the main node. */
async function signals() {
  const data = mkdtempSync(join(tmpdir(), 'studio-net-'))
  const port = await new Promise((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)) }) })
  const backend = spawn(join(import.meta.dirname, '../../target/debug/studio-devserver'), [], { env: { ...process.env, STUDIO_PORT: String(port), STUDIO_DATA: data }, stdio: 'ignore' })
  const exited = new Promise((r) => backend.on('exit', r))
  try {
    const chainId = 600_000 + (process.pid % 90_000)
    await until(async () => (await (await fetch(`http://127.0.0.1:${port}/rpc`, { method: 'POST', headers: { 'x-studio': '1' }, body: JSON.stringify({ method: 'networks.start', params: { chainId } }) })).json()).ok, 'an extra chain')
    assert.equal(anvils(chainId).length, 1)
    backend.kill('SIGTERM')
    await exited
    await sleep(100)
    assert.deepEqual(anvils(chainId), [], 'the extra chain outlived the backend')
    step('SIGTERM ends the extra chains')
  } finally {
    backend.kill('SIGTERM')
    rmSync(data, { recursive: true, force: true })
  }
}

await signals()
await withStudio(bridge)
