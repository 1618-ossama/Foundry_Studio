// The Locks panel: every way of every condition, against a real node. Needs Bitcoin Core: installed, or in
// the folder $BITCOIN_BIN.
import { assert, becomes, step, until, withStudio } from './harness.mjs'

await withStudio(async ({ page, open, rpc, shot }) => {
  if (process.env.BITCOIN_BIN) await rpc('store.set', { key: 'settings', value: { bitcoinDir: process.env.BITCOIN_BIN } })
  if (!(await rpc('bitcoin.status')).path) return console.log('SKIPPED: Bitcoin Core is not installed')
  const p = await open('btc-locks')
  await p.getByRole('button', { name: 'Start Bitcoin Core' }).click()
  await p.getByRole('tab', { name: '2 of 3' }).waitFor({ timeout: 40_000 })
  const ask = (method, params = [], wallet) => rpc('bitcoin.call', { method, params, wallet })
  const height = () => ask('getblockcount')
  const idle = () => until(async () => !(await p.getByRole('status').filter({ has: page.locator('.spinner') }).count()), 'the node', 40_000)
  const balance = async (who) => (await ask('getbalance', ['*', 0], who))

  const tab = async (name) => { await p.getByRole('tab', { name }).click() }
  const createCoin = async () => {
    const before = await height()
    await p.getByRole('button', { name: /^(Create the coin|Make a new coin)$/ }).click()
    await p.getByRole('status', { name: 'State of the coin' }).filter({ hasText: 'Unspent' }).filter({ hasText: '1 confirmation.' }).waitFor()
    await idle()
    assert.equal(await height(), before + 1)
  }
  const row = (way) => p.locator(`li[data-way="${way}"]`)
  /** Tries a way and returns what the node said, next to the answer the panel shows. */
  const attempt = async (way, expected, words) => {
    const r = row(way), answer = r.getByRole('status', { name: 'Answer of the node' })
    await r.getByRole('button', { name: 'Try', exact: true }).click()
    await answer.filter({ hasText: expected ? 'Accepted' : 'Refused' }).waitFor()
    await until(async () => !(await r.getByText('The chain has changed since').count()), 'a fresh answer')
    if (words) await answer.filter({ hasText: words }).waitFor()
  }
  const send = async (way, who) => {
    const before = await balance(who)
    await row(way).getByRole('button', { name: 'Send', exact: true }).click()
    await row(way).getByText('is waiting for a block').waitFor()
    await idle()
    const pool = await ask('getrawmempool')
    assert.equal(pool.length, 1)
    const tx = await ask('getrawtransaction', [pool[0], 1])
    await row(way).getByRole('button', { name: 'Mine a block' }).click()
    await until(async () => !(await ask('getrawmempool')).length, 'the block')
    await idle()
    assert.ok((await ask('getrawtransaction', [pool[0], 1])).confirmations === 1)
    // 0.01 BTC less the fee of 1000 satoshi. The miner also gets rewards, so only the others are counted.
    if (who !== 'Miner') assert.equal(Math.round((await balance(who) - before) * 1e8), 999_000)
    await p.getByRole('status', { name: 'State of the coin' }).filter({ hasText: 'Spent' }).waitFor()
    return tx
  }
  const stepThrough = async (way, ok) => {
    await row(way).getByRole('button', { name: 'Step through its script' }).click()
    const s = await open('btc-script')
    await s.getByText(ok ? 'Unlocked' : 'Stays locked', { exact: true }).waitFor()
    await s.getByText('checked against that transaction').waitFor()
    const ops = await s.getByRole('list', { name: 'Operations' }).locator('button').allInnerTexts()
    await shot(`locks-stepper-${way}`)
    await open('btc-locks')
    return ops
  }
  /** What the funding output really locks, from Bitcoin Core. */
  const lockedBy = async (tx) => {
    const from = await ask('getrawtransaction', [tx.vin[0].txid, 1])
    return from.vout[tx.vin[0].vout].scriptPubKey.address
  }
  const addressOf = async (descriptor) => (await ask('deriveaddresses', [(await ask('getdescriptorinfo', [descriptor])).descriptor]))[0]

  // Two of three.
  await createCoin()
  await attempt('alone', false, 'One is not enough')
  await attempt('twice', false, 'Each key counts once')
  await attempt('order', false, 'same order as their keys')
  await attempt('alice-miner', true)
  await attempt('bob-miner', true)
  await attempt('alice-bob', true)
  await shot('locks-multi')
  assert.ok((await stepThrough('alice-bob', true)).includes('OP_CHECKMULTISIG'))
  await stepThrough('order', false)
  const multi = await send('alice-bob', 'Bob')
  const [, , , script] = multi.vin[0].txinwitness
  const keys = (await ask('decodescript', [script])).asm.split(' ').slice(1, 4)
  // Core's own address for two of these three keys is the one that was paid.
  assert.equal(await lockedBy(multi), await addressOf(`wsh(multi(2,${keys}))`))
  await attempt('alice-miner', false, 'already spent')
  step('two of three: the pairs spend, one signature and wrong orders do not')

  // Not before a block.
  await tab('Block height')
  await createCoin()
  const lock = (await height()) - 1 + 6
  await p.getByText(`is reached after ${lock - (await height())} more blocks`).waitFor()
  await attempt('alice', false, 'Too early')
  await attempt('now', false, 'lock time is lower')
  await attempt('final', false, 'ignored lock time')
  await shot('locks-cltv-early')
  await p.getByRole('button', { name: /^Mine \d+ blocks$/ }).click()
  await until(async () => (await height()) === lock, 'the height')
  await idle()
  await attempt('now', false, 'lock time is lower')
  await attempt('final', false, 'ignored lock time')
  await attempt('bob', false, "Alice's key only")
  await attempt('alice', true)
  await stepThrough('now', false)
  const cltv = await send('alice', 'Alice')
  assert.equal(cltv.locktime, lock)
  assert.equal((await ask('decodescript', [cltv.vin[0].txinwitness[1]])).asm.split(' ')[0], String(lock))
  step('a block height: refused before it, and for other ways to get round it')

  // Not until the coin has an age.
  await tab('Age')
  await createCoin()
  await attempt('bob', false, 'not old enough')
  await attempt('none', false, 'age of 0 blocks')
  await p.getByRole('button', { name: 'Mine 2 blocks' }).click()
  await p.getByText('The coin is old enough.').waitFor()
  await idle()
  await attempt('old', false, 'version 1')
  await attempt('alice', false, "Only Bob's key")
  await attempt('bob', true)
  const csv = await send('bob', 'Bob')
  assert.equal(csv.vin[0].sequence, 3)
  step("an age: refused while the coin is young, and when the input does not claim it")

  // A secret or a timeout.
  await tab('Secret or timeout')
  await createCoin()
  await attempt('guess', false, 'not the hash in the script')
  await attempt('thief', false, "asks for Bob's signature")
  await attempt('early', false, 'claims none')
  await attempt('refund', false, 'Too early')
  await attempt('claim', true)
  const claim = await send('claim', 'Bob')
  const [, secret, , htlc] = claim.vin[0].txinwitness
  const { createHash } = await import('node:crypto')
  assert.ok((await ask('decodescript', [htlc])).asm.includes(createHash('sha256').update(Buffer.from(secret, 'hex')).digest('hex')))
  await createCoin()
  await p.getByRole('button', { name: /^Mine \d+ blocks$/ }).click()
  await p.getByText(/The chain has reached height/).waitFor()
  await idle()
  await attempt('refund', true)
  await shot('locks-htlc')
  await send('refund', 'Alice')
  step('a hash lock: the secret takes it, or the timeout gives it back')

  // Taproot.
  await tab('Taproot')
  await createCoin()
  await attempt('thief', false, "made from Alice's key")
  await attempt('guess', false, 'not the hash in the script')
  await attempt('one', false, 'count is 1')
  await attempt('forged', false, 'commits to two scripts')
  await attempt('secret', true)
  await attempt('pair', true)
  await attempt('key', true)
  const sizes = {}
  for (const id of ['key', 'secret', 'pair']) {
    const cells = await p.locator(`tr[data-size="${id}"] td`).allInnerTexts()
    sizes[id] = { items: +cells[1], bytes: +cells[2], vbytes: +cells[3] }
  }
  // One item of 64 bytes, its length and the count before them: 66.
  assert.deepEqual([sizes.key.items, sizes.key.bytes], [1, 66])
  assert.deepEqual([sizes.secret.items, sizes.pair.items], [4, 4])
  assert.ok(sizes.key.vbytes < sizes.secret.vbytes && sizes.key.vbytes < sizes.pair.vbytes)
  await row('key').locator('summary').click()
  await shot('locks-tap')
  await p.locator('table[aria-label="The three ways compared"]').scrollIntoViewIfNeeded()
  await shot('locks-tap-compare')
  assert.ok((await stepThrough('pair', true)).includes('OP_CHECKSIGADD'))
  await stepThrough('key', true)
  const pair = await send('pair', 'Bob')
  assert.equal(pair.vsize, sizes.pair.vbytes)
  const proof = pair.vin[0].txinwitness.at(-1), leaves = pair.vin[0].txinwitness.at(-2)
  assert.equal(proof.length, 2 * 65)
  // Leaf 2 as Bitcoin Core reads it: two keys counted up to 2. That the coin committed to it is what the node checked.
  const asm = (await ask('decodescript', [leaves])).asm
  assert.match(asm, /^[0-9a-f]{64} OP_CHECKSIG [0-9a-f]{64} OP_CHECKSIGADD 2 OP_NUMEQUAL$/)
  // The key path shows neither script nor key: 64 bytes of signature.
  await createCoin()
  await attempt('key', true)
  const alone = await send('key', 'Alice')
  assert.deepEqual(alone.vin[0].txinwitness.map((w) => w.length), [128])
  step('taproot: the key or one of two leaves, and nothing else')

  // Coins stay with their chain.
  await createCoin()
  const coin = await p.locator('.locks-coin').innerText()
  const bitcoin = await open('bitcoin')
  await bitcoin.getByRole('button', { name: 'Stop' }).click()
  await open('btc-locks')
  await p.getByRole('button', { name: 'Start Bitcoin Core' }).click()
  await p.getByRole('tab', { name: 'Taproot' }).click()
  await p.getByRole('status', { name: 'State of the coin' }).filter({ hasText: 'Unspent' }).waitFor({ timeout: 40_000 })
  assert.equal(await p.locator('.locks-coin').innerText(), coin)
  await idle()
  await attempt('key', true)
  // The panel about 500 px wide, and about 1100.
  await row('key').locator('summary').click()
  for (const [viewport, least, most] of [[2700, 1000, 1200], [1270, 450, 540]]) {
    await page.setViewportSize({ width: viewport, height: 1000 })
    await until(() => p.evaluate((e, [a, b]) => e.clientWidth >= a && e.clientWidth <= b, [least, most]), `a panel ${least} to ${most} px wide`)
    await shot(`locks-${least}`)
    assert.ok(await p.locator('.locks').evaluate((e) => e.parentElement.scrollWidth <= e.parentElement.clientWidth), `no sideways scrolling at ${least}`)
  }
  await p.locator('.locks h2').scrollIntoViewIfNeeded()
  await shot('locks-top')
  await page.setViewportSize({ width: 1400, height: 1000 })
  await open('bitcoin')
  await bitcoin.getByRole('button', { name: 'Stop' }).click()
  await bitcoin.getByRole('button', { name: 'Start a new chain' }).click()
  await bitcoin.getByText('Newest block').waitFor({ timeout: 40_000 })
  await open('btc-locks')
  await p.getByRole('button', { name: 'Create the coin' }).waitFor()
  await becomes(async () => (await rpc('store.get', { key: 'btc-locks' })).coins, {}, 'no coins kept')
  await open('bitcoin')
  await bitcoin.getByRole('button', { name: 'Stop' }).click()
  await bitcoin.getByRole('button', { name: 'Start a new chain' }).waitFor()
  step('coins are kept over a restart, and forgotten with a new chain')
}, { width: 1400, height: 1000 })
