// The Bitcoin lessons, step by step as a learner would. Needs Bitcoin Core: installed, or in $BITCOIN_BIN.
import { assert, step, until, withStudio } from './harness.mjs'

await withStudio(async ({ page, rpc, open, shot }) => {
  const panel = await open('learn')
  const w = panel.locator('.learn-widget')
  const lesson = (title) => panel.locator('.learn-nav button', { hasText: title }).click()
  const goto = async (title, i) => { await lesson(title); await panel.locator('.learn-steps button').nth(i).click() }
  const idle = (what) => until(async () => !(await w.locator('button', { hasText: 'Working…' }).count()), what, 30_000)
  const noError = async (what) => assert.deepEqual(await w.locator('.error-box').allInnerTexts(), [], what)
  const press = async (name) => { await w.getByRole('button', { name, exact: true }).click(); await idle(name); await noError(name) }
  /** Predicts, runs, and compares with a value worked out here. */
  const check = async (button, want, name) => {
    await panel.locator('.learn-check input').fill(String(want))
    await press(button)
    const badge = panel.locator('.learn-check [role=status]')
    await badge.waitFor()
    assert.match(await badge.innerText(), /Matches the run/, `${name}: ${await badge.innerText()}`)
    for (const width of [500, 1100]) {
      await page.setViewportSize({ width, height: 1100 })
      // What scrolls sideways, if anything: the lesson itself, or a box in it.
      const wide = () => panel.locator('.learn-main').evaluate((main) => [main, ...main.querySelectorAll('.learn-widget, .learn-widget *')]
        .filter((e) => !e.closest('.react-flow, svg') && ['auto', 'scroll'].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1)
        .map((e) => `${e.className} ${e.scrollWidth}>${e.clientWidth}`)
        // A table wider than its place would reach into the margin without a scroll bar.
        .concat([...main.querySelectorAll('.learn-widget table')].filter((t) => t.getBoundingClientRect().right > t.closest('.learn-widget').getBoundingClientRect().right + 1).map((t) => `table ${t.innerText.slice(0, 40)}`)))
      await until(async () => !(await wide()).length, `${name} at ${width} px: ${await wide()}`, 3000)
      if (width === 500) await shot(`narrow-${name.replaceAll(' ', '-')}`)
    }
    await page.setViewportSize({ width: 1500, height: 1100 })
    step(name)
  }
  const ask = (method, params = [], wallet) => rpc('bitcoin.call', { method, params, wallet })
  const sat = (value) => Math.round(value * 1e8)
  const stat = (label) => w.locator('.stat', { hasText: label }).locator('strong').innerText()
  const row = (text) => w.locator('tr', { hasText: text }).first().innerText()

  // Without a node: the two calculations. Without Bitcoin Core: a way to the workspace.
  await goto('Double spends', 2)
  // Section 11 of the paper: q = 0.3 needs z = 24 to stay below 0.1%.
  await check('Calculate', 24, 'blocks to wait')
  await shot('lb-odds')
  await goto('Difficulty', 0)
  // 1,262,152,739 - 1,261,130,161 = 1,022,578 s, less than the 1,209,600 of two weeks.
  await check('Calculate the new target', 'smaller', 'a real retarget')
  await w.getByText('The same bits as the real block 32,256').waitFor()
  assert.equal(await stat('New bits'), '0x1d00d86a')
  await shot('lb-target')
  for (const [block, bits] of [['2016', '0x1d00ffff'], ['68544', '0x1c0168fd'], ['46368', '0x1d00e1fd']]) {
    await w.getByLabel('A real adjustment, at block').selectOption(block)
    await press('Calculate the new target')
    assert.equal(await stat('New bits'), bits)
    await w.getByText('The same bits as the real block').waitFor()
  }
  await goto('Difficulty', 1)
  await check('Run the model', 2 * 10, 'half of the miners leave')
  await w.locator('svg').first().scrollIntoViewIfNeeded()
  await shot('lb-miners')

  await goto('Coins, not accounts', 0)
  const start = w.getByRole('button', { name: 'Start the chain' })
  const missing = w.getByRole('button', { name: 'Go to the Bitcoin workspace' })
  await start.or(missing).waitFor()
  if (await missing.count()) {
    await shot('lb-missing')
    if (!process.env.BITCOIN_BIN) return console.log('SKIPPED: Bitcoin Core is not installed')
    await missing.click()
    await page.locator('[data-panel="bitcoin"]').waitFor()
    const settings = (await rpc('store.get', { key: 'settings' })) ?? {}
    await rpc('store.set', { key: 'settings', value: { ...settings, bitcoinDir: process.env.BITCOIN_BIN } })
    await open('learn')
    await goto('Coins, not accounts', 1)
    await goto('Coins, not accounts', 0)
  }
  await shot('lb-gate')
  await start.click()
  await w.getByRole('button', { name: 'Pay Alice 0.3 and 0.2 BTC' }).waitFor({ timeout: 30_000 })

  // Something of the learner's own that has to stay waiting through all of it.
  const own = await ask('sendtoaddress', [await ask('getnewaddress', [], 'Alice'), 0.5], 'Bob')

  const before = (await ask('listunspent', [0], 'Alice')).length
  await check('Pay Alice 0.3 and 0.2 BTC', 2, 'coins: two more')
  assert.equal((await ask('listunspent', [0], 'Alice')).length, before + 2)
  await shot('lb-coins')

  await goto('Coins, not accounts', 1)
  // 0.5 BTC in, 0.2 to Bob, 1,000 fee.
  await check('Build, sign and mine the payment', 50_000_000 - 20_000_000 - 1000, 'change')
  await shot('lb-payment')

  await goto('Coins, not accounts', 2)
  const waiting = await ask('getrawmempool')
  await check('Build it and ask the node (nothing is sent)', 50_000_000 - 20_000_000, 'forgotten change')
  await w.getByText('The fee is so high').waitFor()
  await w.getByText('Would be accepted').waitFor()
  assert.deepEqual(await ask('getrawmempool'), waiting, 'nothing was sent')
  await shot('lb-forgot')

  const tipTxs = async () => (await ask('getblock', [await ask('getbestblockhash'), 2])).tx.slice(1)
  await goto('Fees and waiting', 0)
  // C offers 15 per vbyte; B pays more in total at 6.
  await check('Send all three, then mine room for one', 'C', 'the best price per byte wins')
  const [mined, ...rest] = await tipTxs()
  assert.ok(!rest.length && Math.abs(sat(mined.fee) / mined.vsize - 15) < 0.2, 'the block holds C alone')
  await shot('lb-market')

  await goto('Fees and waiting', 1)
  await check('Send a payment, then try to change it', 'no', 'replacement')
  assert.match(await row('Other bytes'), /insufficient fee/)
  assert.match(await row('First, 2 sat'), /replaced/)
  await shot('lb-replace')

  await goto('Fees and waiting', 2)
  // Parent and child: about (1·141 + 30·110) / 251 = 13.7 per vbyte, more than the rival's 5.
  await check('Send parent and rival, then the child', 'parent', 'child pays for parent')
  assert.equal((await tipTxs()).length, 2)
  await shot('lb-cpfp')

  await goto('Double spends', 0)
  await check('Send the coin to Bob, then to Alice', 'second', 'double spend')
  assert.equal(await w.getByText('Gone', { exact: true }).count(), 1)
  await shot('lb-double')

  await goto('Double spends', 1)
  await press('Pay Bob and put it in a block')
  const paid = (await tipTxs())[0].txid
  const height = await ask('getblockcount')
  assert.equal((await ask('gettransaction', [paid], 'Bob')).confirmations, 1)
  await check('Replace that block with two others', 'no', 'a block taken back')
  assert.equal(await ask('getblockcount'), height + 1)
  assert.ok((await ask('gettransaction', [paid], 'Bob')).confirmations < 0)
  await shot('lb-reorg')
  // Blocks on top in between: the step says so, and leaves them alone.
  await press('Pay Bob and put it in a block')
  await ask('generateblock', [await ask('getnewaddress', [], 'Miner'), []])
  await w.getByRole('button', { name: 'Replace that block with two others' }).click()
  await w.getByText('no longer the one with the payment').waitFor()

  await goto('Difficulty', 2)
  await check('Read two block headers', 'yes', 'regtest keeps its target')

  await goto('Payment channels', 0)
  await check('Lock the coins together', 'no', 'one signature is not enough')
  await w.getByText('script-verify').waitFor()
  await shot('lb-open')
  await goto('Payment channels', 1)
  const blocks = await ask('getblockcount')
  await check('Pay Bob twice inside the channel', 0, 'payments off the chain')
  assert.equal(await ask('getblockcount'), blocks, 'the open channel was used, and no block made')
  await shot('lb-update')
  await goto('Payment channels', 2)
  await check('Close with the newest state', 'refused', 'closing')
  assert.match(await row('1 block on the commitment'), /non-BIP68-final/)
  // 800,000 to Bob; Alice's 200,000 less 1,000 for the commitment and 500 for her sweep.
  assert.deepEqual([await stat('Alice has received'), await stat('Bob has received')], ['198,500 sat', '800,000 sat'])
  await shot('lb-close')
  await goto('Payment channels', 3)
  // The channel is closed, so this run opens another one.
  await check('Alice cheats: send the old state', 'bob', 'the penalty')
  assert.deepEqual([await stat('Alice has received'), await stat('Bob has received')], ['0 sat', `${(300_000 + 700_000 - 1000 - 500).toLocaleString('en')} sat`])
  await shot('lb-cheat')
  await w.getByRole('checkbox').check()
  await press('Alice cheats: send the old state')
  assert.equal(await stat('Alice has received'), '698,500 sat')
  await w.getByText('The cheat worked').waitFor()

  assert.ok((await ask('getrawmempool')).includes(own), 'the waiting transaction of the learner is still waiting')
  step('what the learner had waiting is untouched')

  await rpc('bitcoin.stop')
}, { width: 1500, height: 1100 })
