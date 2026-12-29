// Node control (including forks and hardforks) and the DeFi lab, checked against the arithmetic.
import { spawn } from 'node:child_process'
import { assert, becomes, flat, serve, step, until, withStudio } from './harness.mjs'

const num = (s) => Number(s.replace(/,/g, ''))
const E = 10n ** 18n
const DEAD = '0x000000000000000000000000000000000000dEaD', BEEF = '0x000000000000000000000000000000000000bEEF'

async function nodeControl({ page, rpc, open, inPage, app }) {
  const n = await open('node')
  const chain = (method, ...params) => rpc('rpc.call', { method, params })
  const latest = () => chain('eth_getBlockByNumber', 'latest', false)
  const press = (name) => n.getByRole('button', { name, exact: true }).click()
  const start = async () => { await press('Start'); await n.getByTestId('block').waitFor() }
  const stop = async () => { await press('Stop'); await n.getByRole('button', { name: 'Start', exact: true }).waitFor() }

  await n.getByLabel('Preset').selectOption({ label: 'Congested network (12 s blocks, high base fee)' })
  await n.getByLabel('Save this configuration as').fill('mine')
  await press('Save')
  await start()
  assert.equal(await chain('anvil_getIntervalMining'), 12)
  assert.equal(Number((await latest()).baseFeePerGas), 100e9)
  await stop()
  await n.getByLabel('Preset').selectOption({ label: 'Saved: mine' })
  assert.equal(await n.getByLabel('Block time (s)').inputValue(), '12')
  await press('Delete')
  await n.getByLabel('Preset').selectOption('0')
  await n.getByLabel('Port').fill('99999')
  assert.ok(await n.getByRole('button', { name: 'Start', exact: true }).isDisabled())
  await n.getByLabel('Port').fill('')

  await n.getByLabel('Hardfork').selectOption('cancun')
  await start()
  assert.equal((await chain('anvil_nodeInfo')).hardFork, 'Cancun')
  // CLZ arrived later than Cancun, so it must be an invalid opcode here.
  assert.equal(await app(async (c, s) => (await c.traceCall({ from: s.get().accounts[0], to: '0x00000000000000000000000000000000c0dec0de', data: '0x' }, '0x60011e00')).failed), true)
  await stop()
  await n.getByLabel('Hardfork').selectOption('')
  await start()
  step('presets, saved configurations, validation, hardfork')

  await n.getByLabel('Blocks', { exact: true }).fill('5')
  await press('Mine')
  await until(async () => (await n.getByTestId('block').innerText()) === '5', 'five blocks')
  await n.getByLabel('Snapshot name').fill('five')
  await press('Take snapshot')
  await n.getByTestId('snapshot').waitFor()
  const t0 = Number((await latest()).timestamp)
  await press('+1 day')
  await until(async () => Number((await latest()).timestamp) - t0 >= 86_400, 'a day')
  await press('+1 hour')
  await until(async () => { const d = Number((await latest()).timestamp) - t0; return d >= 90_000 && d < 90_060 }, 'a day and an hour')
  await n.getByLabel('Snapshot name').fill('later')
  await press('Take snapshot')
  await until(async () => (await n.getByTestId('snapshot').count()) === 2, 'the second snapshot')
  for (let i = 0; i < 2; i++) {
    // Twice: a snapshot is consumed by reverting to it, so the app has to take it again.
    await n.getByTestId('snapshot').first().getByRole('button', { name: 'Revert' }).click()
    await until(async () => Number(await chain('eth_blockNumber')) === 5 && (await n.getByTestId('snapshot').count()) === 1, 'the revert')
    await press('+1 hour')
    await until(async () => Number(await chain('eth_blockNumber')) === 6, 'a block after the revert')
  }
  step('mining, time travel, reusable snapshots')

  await n.getByLabel('Address', { exact: true }).fill(DEAD)
  await n.getByLabel('Balance (ETH)').fill('7')
  await press('Set balance')
  await until(async () => BigInt(await chain('eth_getBalance', DEAD, 'latest')) === 7n * E, 'the balance')
  await n.getByLabel('Impersonate address').fill(DEAD)
  await press('Impersonate')
  await until(() => inPage(() => window.studio.get().accounts.length === 11), 'the impersonated account')
  await n.getByLabel('Mining mode').selectOption('manual')
  await until(async () => (await chain('anvil_getAutomine')) === false, 'manual mining')
  await chain('eth_sendTransaction', { from: DEAD, to: DEAD, value: '0x1' })
  await n.getByText('Pending pool (1)').waitFor()
  await press('Mine block')
  await n.getByText('Pending pool (0)').waitFor()
  await n.getByLabel('Interval (s)').fill('2')
  await press('Set interval')
  await until(async () => (await chain('anvil_getIntervalMining')) === 2, 'interval mining')
  await n.getByLabel('Mining mode').selectOption('auto')
  await until(async () => (await chain('anvil_getAutomine')) === true && !(await chain('anvil_getIntervalMining')), 'automine')
  await n.getByLabel('Next block’s base fee (gwei)').fill('77')
  await press('Set')
  await n.getByLabel('Blocks', { exact: true }).fill('1')
  await press('Mine')
  await until(async () => Number((await latest()).baseFeePerGas) === 77e9, 'the base fee')
  const hash = (await latest()).hash
  await press('Reorg chain')
  await until(async () => (await latest()).hash !== hash, 'the reorg')
  step('balances, impersonation, mining modes, base fee, reorg')

  await n.getByLabel('Scenario name').fill('With Dead 7')
  await press('Save chain state')
  await n.getByTestId('scenario').waitFor()
  const saved = await chain('eth_blockNumber')
  await chain('anvil_setBalance', DEAD, '0x0')
  await chain('anvil_setBalance', BEEF, '0x5')
  await chain('anvil_mine', '0x3')
  await n.getByTestId('scenario').getByRole('button', { name: 'Load' }).click()
  await until(async () => (await chain('eth_blockNumber')) === saved && BigInt(await chain('eth_getBalance', DEAD, 'latest')) > 6n * E && BigInt(await chain('eth_getBalance', BEEF, 'latest')) === 0n, 'the scenario')
  await n.getByRole('button', { name: /Delete scenario/ }).click()
  await n.getByTestId('scenario').waitFor({ state: 'detached' })
  await becomes(() => rpc('store.get', { key: 'scenario-with-dead-7' }), null, 'the scenario deleted')
  step('whole-chain scenarios')

  // A fork of another local chain: same mechanism as a public one, without the network.
  const { proc: origin, port } = await serve((port) => spawn('anvil', ['--port', String(port), '--chain-id', '4242', '--silent']))
  const upstream = async (method, ...params) => (await (await fetch(`http://127.0.0.1:${port}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result
  try {
    await until(() => upstream('eth_chainId'), 'the origin chain')
    await upstream('anvil_setBalance', BEEF, '0x2a')
    await upstream('anvil_mine', '0x7')
    await stop()
    await n.getByLabel('Fork from RPC URL').fill('not a url')
    await n.getByText('Must start with http').waitFor()
    await n.getByLabel('Fork from RPC URL').fill(`http://127.0.0.1:${port}`)
    await n.getByLabel('Fork at block').fill('5')
    await start()
    await n.getByText(`Forked from http://127.0.0.1:${port}`).waitFor()
    assert.equal(Number(await chain('eth_blockNumber')), 5)
    assert.equal(await chain('eth_chainId'), '0x1092')
    assert.equal(await chain('eth_getBalance', BEEF, 'latest'), '0x2a')
    await chain('anvil_setBalance', BEEF, '0x1')
    assert.equal(await upstream('eth_getBalance', BEEF, 'latest'), '0x2a', 'the original must not change')
    await stop()
    await n.getByLabel('Fork from RPC URL').fill('')
  } finally {
    origin.kill()
  }
  step('forking')
}

async function defi({ page, rpc, open, inPage }) {
  const d = await open('defi')
  const idle = async () => {
    await page.waitForTimeout(150)
    await page.waitForFunction(() => !document.querySelector('[data-panel="defi"] .toolbar .badge'), null, { timeout: 40_000 })
  }
  const press = async (name) => { await d.getByRole('button', { name }).click(); await idle() }
  const setUp = async () => { await d.getByRole('button', { name: 'Set up lab' }).click(); await d.getByRole('tab', { name: 'Map' }).waitFor({ timeout: 40_000 }); await idle() }
  await setUp()
  await d.locator('.react-flow__node', { hasText: 'AMM pool' }).click()
  assert.match(await flat(d.locator('.defi-detail')), /Spot price \| 2,000 USD/)

  await d.getByRole('tab', { name: 'Swap (AMM)' }).click()
  const expected = Number((5n * E * 9970n * 200_000n * E) / (100n * E * 10_000n + 5n * E * 9970n)) / 1e18
  await until(async () => Math.abs(num((await d.getByTestId('quote').innerText()).split(' ')[0]) - expected) < 1e-5, `a quote of ${expected}`)
  await press('Execute swap')
  assert.match(await d.getByTestId('swap-result').innerText(), /Matched the quote/)
  await press('Add liquidity')
  await press('Random trades')
  await press('Remove liquidity')
  await d.getByRole('slider', { name: 'Victim slippage tolerance' }).fill('15')
  await press('Run sandwich')
  assert.match(await d.getByTestId('sandwich-result').innerText(), /Victim sandwiched/)
  await d.getByRole('slider', { name: 'Victim slippage tolerance' }).fill('0.5')
  await press('Run sandwich')
  assert.match(await d.getByTestId('sandwich-result').innerText(), /Victim protected/)
  step('swap matches x·y=k; liquidity; random trades; sandwich with and without protection')

  await d.getByRole('tab', { name: 'Lending' }).click()
  const row = (name) => d.locator('.defi-positions tbody tr', { hasText: name })
  const act = async (label) => { await d.locator('.defi-act', { hasText: label }).click(); await idle() }
  const debt = async () => num(await row('Bob').locator('td').nth(2).innerText())
  await act('Deposit')
  await d.getByLabel('Borrow (USD)').fill('16000')
  await act('Borrow')
  await d.locator('.error-box', { hasText: '75%' }).waitFor()
  await d.getByLabel('Borrow (USD)').fill('14000')
  await act('Borrow')
  assert.match(await row('Bob').innerText(), /1\.143/) // 10 * 2000 * 0.8 / 14000
  assert.match(await d.getByTestId('liq-price').innerText(), /1,750/) // 14000 / (10 * 0.8)
  await press('Liquidate Bob')
  await d.locator('.error-box', { hasText: 'healthy' }).waitFor()
  const before = await debt()
  await press('Skip 30 days')
  assert.ok(Math.abs((await debt()) - before - (14_000 * 0.05 * 30) / 365) < 1, '5% APR for 30 days')
  const price = d.getByRole('slider', { name: 'Oracle price' })
  await price.fill('1700')
  await price.press('ArrowLeft')
  await until(async () => /liquidatable/.test(await row('Bob').innerText()), 'Bob to become liquidatable')
  await idle()
  await press('Liquidate Bob')
  const [, repaid, seized] = (await d.getByTestId('liquidation-result').innerText()).match(/repaid ([\d,.]+) USD, seized ([\d.]+)/)
  assert.ok(Math.abs(num(seized) - (num(repaid) * 1.05) / 1690) < 1e-3, 'the 5% bonus')
  assert.match(await row('Bob').innerText(), /No debt/)
  await press('Reset to 2,000')
  await d.getByLabel('Price step').selectOption('30')
  await press('Run price crash')
  assert.match(await d.getByTestId('crash-log').innerText(), /Bad debt/)
  step('health factor, interest, liquidation bonus, bad debt')

  await d.getByRole('tab', { name: 'Activity' }).click()
  await d.locator('.defi-activity tbody tr').first().click()
  await page.locator('[data-panel="transaction"]').getByText('Success', { exact: true }).waitFor()
  assert.equal(await inPage(() => window.studio.get().workspace), 'simulate', 'it opens beside the list')
  await open('defi')
  await rpc('rpc.call', { method: 'anvil_reset', params: [] })
  await d.getByText('The node was reset').waitFor()
  await setUp()
  step('activity log; a reset chain is noticed')
}

// Changes that mine no block: no new head tells the views to read again.
async function unmined({ page, rpc, open, project, node, inPage, app, shot }) {
  await project('starter')
  const url = await node()
  const bob = await inPage(() => window.studio.get().accounts[1])
  await app(async (c, s) => c.deploy(s.labContract('Layout')))
  const panel = (id) => page.locator(`[data-panel="${id}"]`)
  // Panels of another workspace stay as they are, out of sight: their text can be read without showing them.
  const says = async (id, text) => (await panel(id).textContent()).includes(text)
  await open('home')
  await until(() => says('home', '10,000 ETH'), 'the balances on the dashboard')
  const chain = await open('chain')
  await chain.getByRole('tab', { name: 'Accounts' }).click()
  await chain.locator('tr:visible', { hasText: '10,000 ETH' }).first().waitFor()
  const sto = await open('storage')
  const slots = sto.locator('.sto-main .sto-slots')
  await until(async () => (await flat(slots)).includes('flag | true'), 'the declared variables')

  // Storage, written by the page while the panel is on screen.
  const layout = await inPage(() => Object.entries(window.studio.get().labels).find(([, l]) => l.contract === 'Layout')[0])
  await app((c, s, a) => c.rpc('anvil_setStorageAt', a, `0x${'0'.repeat(64)}`, `0x${'0'.repeat(64)}`), layout)
  await until(async () => (await flat(slots)).includes('flag | false'), 'the written slot')
  await shot('unmined-storage')

  const n = await open('node')
  const block = await rpc('rpc.call', { method: 'eth_blockNumber' })
  await n.getByLabel('Address', { exact: true }).fill(bob)
  await n.getByLabel('Balance (ETH)').fill('1234')
  await n.getByRole('button', { name: 'Set balance', exact: true }).click()
  await until(() => says('home', '1,234 ETH'), 'the new balance on the dashboard')
  await until(() => says('chain', '1,234 ETH'), 'the new balance among the accounts')
  assert.equal(await rpc('rpc.call', { method: 'eth_blockNumber' }), block, 'nothing was mined')
  step('a balance or a slot set without a block is shown at once')

  // From a terminal: the page hears nothing of it until somebody looks again.
  const terminal = (eth) => new Promise((done, fail) => spawn('cast', ['rpc', '--rpc-url', url, 'anvil_setBalance', bob, `0x${(BigInt(eth) * E).toString(16)}`], { stdio: 'ignore' }).on('exit', (code) => (code ? fail(new Error(`cast: ${code}`)) : done())))
  await open('home')
  await until(() => says('home', '1,234 ETH'), 'the dashboard')
  // Showing it has just asked for a read; that one is over before the terminal speaks.
  await page.waitForTimeout(500)
  await terminal(2345)
  await page.waitForTimeout(600)
  assert.ok(await says('home', '1,234 ETH'), 'nothing is polled')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await until(() => says('home', '2,345 ETH'), 'the balance after the window is focused')
  await page.waitForTimeout(500)
  await terminal(3456)
  await open('interact')
  await open('home')
  await until(() => says('home', '3,456 ETH'), 'the balance after a panel is shown')

  // The app's own Cast panel, beside the dashboard.
  const cast = await open('cast')
  await cast.getByRole('tab', { name: 'Raw arguments' }).click()
  await cast.getByLabel('Arguments to cast').fill(`rpc --rpc-url ${url} anvil_setBalance ${bob} 0x${(4567n * E).toString(16)}`)
  await page.waitForTimeout(400)
  await cast.getByRole('button', { name: 'Run', exact: true }).click()
  await until(() => says('home', '4,567 ETH'), 'the balance after a Cast command')
  await shot('unmined-cast')
  await page.setViewportSize({ width: 700, height: 900 })
  await open('home')
  await shot('unmined-narrow')
  step('changes made elsewhere are read when looked at again, and after a Cast command')
}

await Promise.all([withStudio(nodeControl), withStudio(defi)])
await withStudio(unmined)
