// Runs every step of the "Accounts and rollups" lessons, and checks what the chain itself says.
import { assert, step, until, withStudio } from './harness.mjs'

const ETH = 10n ** 18n

await withStudio(async ({ page, rpc, open, node, inPage, shot }) => {
  await node()
  const panel = await open('learn')
  const chain = (method, ...params) => rpc('rpc.call', { method, params })
  const wei = async (a) => BigInt(await chain('eth_getBalance', a, 'latest'))
  const accounts = await inPage(() => window.studio.get().accounts)
  const lessons = await inPage(async () => (await import('/src/panels/learn-lessons-accounts.ts')).ACCOUNTS)

  const w = panel.locator('.learn-widget')
  const rows = w.locator('.acc-log tbody tr')
  const idle = () => until(async () => !(await w.locator('button', { hasText: 'Working…' }).count()) && !(await w.locator('[aria-busy=true]').count()), 'the experiment to finish', 30_000)
  const press = async (name) => { await w.getByRole('button', { name, exact: true }).click(); await idle() }
  const value = (key) => w.locator('.kv dt', { hasText: key }).locator('xpath=following-sibling::dd[1]').first().innerText()
  const address = async (key) => (await value(key)).match(/0x[0-9a-fA-F]{40}/)[0]
  /** The last row of the last table of transactions says this. */
  const last = async (text) => until(async () => (await rows.last().innerText()).includes(text), `a transaction that says "${text}"`)
  const clean = async (at) => assert.deepEqual(await w.locator('.error-box').allInnerTexts(), [], at)
  const answer = async (s, want) => {
    await panel.locator('.learn-check input').fill(String(want))
    await panel.getByText('Matches the run').waitFor({ timeout: 5000 }).catch(async () => {
      assert.fail(`${s.title}: expected ${want}, the run gave ${await panel.locator('.learn-check [role=status] code').innerText()}`)
    })
  }

  // What each step does after its first button, and the answer the test works out for itself.
  const play = {
    plain: async () => {
      const before = Number(await chain('eth_getTransactionCount', accounts[0], 'latest'))
      await press('Pay three people')
      return Number(await chain('eth_getTransactionCount', accounts[0], 'latest')) - before
    },
    batch: async () => {
      const before = Number(await chain('eth_getTransactionCount', accounts[1], 'latest'))
      await press('Deploy the account and pay three people')
      const sent = Number(await chain('eth_getTransactionCount', accounts[1], 'latest')) - before
      const account = await address('Contract account')
      assert.equal(await wei(account), 10n * ETH - (6n * ETH) / 10n)
      assert.equal(await wei(await address('Key that signed')), 0n)
      await press('Send the signature again')
      await last('not from a key of this account')
      await press('Raise the amounts after signing')
      await last('not from a key of this account')
      assert.equal(await wei(account), 10n * ETH - (6n * ETH) / 10n, 'nothing more left the account')
      return sent
    },
    limit: async () => {
      await press('Try three payments of 0.4 ETH')
      assert.equal(await rows.count(), 3)
      await last('over the daily limit: 0.2 ETH is left today')
      await press('Split it into one batch')
      await last('over the daily limit')
      await press('Let the second key call a function')
      await last('may only send ether')
      await press("Pay with the owner's key")
      await last('Done')
      await press('Pay with the second key')
      await last('Refused')
      await press('Move the clock one day ahead')
      await w.getByText('stays so until Anvil is restarted').waitFor()
      await press('Pay with the second key')
      await last('Done')
      return Math.floor(1 / 0.4)
    },
    'op-self': async () => {
      await press('Sign an operation and have it sent')
      const key = await address('Signing key')
      assert.equal(Number(await chain('eth_getTransactionCount', key, 'latest')), 0)
      await w.getByText('(the account)').waitFor()
      return await wei(key)
    },
    'op-paymaster': async () => {
      await press('Send with a paymaster')
      const [before, after] = (await value("Paymaster's deposit")).split(',')
      assert.notEqual(before.split(' before')[0], after.trim().split(' after')[0], 'the paymaster was charged')
      await press('Try an account that is not on the list')
      await last('paymaster refused')
      return 0
    },
    'op-failed': async () => {
      const before = await wei(accounts[1])
      await press('Send an operation whose call fails')
      await w.getByText('Failed in execution').waitFor()
      assert.equal(await value("Account's next nonce"), '1')
      // The bundler is account 1: it ends with more than it had, so it was repaid and more.
      return (await wei(accounts[1])) > before ? 'yes' : 'no'
    },
    'op-refused': async () => {
      const before = await wei(accounts[1])
      await press('Send an operation with a wrong signature')
      await last('signature refused')
      const after = await wei(accounts[1])
      assert.ok(after < before, 'the bundler paid for gas and got nothing')
      await press('Replay a handled operation')
      await last('wrong nonce')
      assert.equal(await rows.count(), 3)
      return 0
    },
    delegate: async () => {
      await press('Sign and send the authorisation')
      const account = await address('Account'), code = await chain('eth_getCode', account, 'latest')
      assert.equal(code.toLowerCase(), `0xef0100${(await address('The Batcher contract')).slice(2)}`.toLowerCase())
      assert.match(await value('Transaction type'), /^4/)
      return (code.length - 2) / 2
    },
    'delegate-batch': async () => {
      await press('Delegate, then batch')
      const account = await address('Account'), board = await address('The board was called by')
      assert.equal(board.toLowerCase(), account.toLowerCase())
      assert.equal(await wei(account), 3n * ETH - (await spent(account)))
      await press('Let a stranger use the batch')
      await last('only the account itself')
      return 'account'
    },
    revoke: async () => {
      await press('Delegate, then take it back')
      await w.getByText('an ordinary account again').waitFor()
      return 0
    },
    danger: async () => {
      await press('Sign for a sweeper')
      assert.equal(await value('Thief'), '6 ETH')
      await press('Sign for a wallet that anybody can initialise')
      assert.equal(await value('The stranger took'), '5 ETH')
      assert.equal(await value('The account started with'), '5 ETH')
      return 0
    },
    'roll-batch': async () => {
      await press('Open a rollup with four deposits')
      await press('Post an honest batch')
      await press('Recompute it yourself')
      assert.equal(await w.getByText('Same', { exact: true }).count(), 3)
      assert.match(await w.getByRole('table', { name: 'After' }).locator('tbody tr').nth(1).innerText(), /Bob\s+4 ETH/)
      return 3 + 2 - 1
    },
    'roll-withdraw': async () => {
      await press('Post a batch and withdraw at once')
      await last('not in the final root')
      await press('Let the window pass')
      await press('Withdraw again')
      await last('Done')
      assert.equal(await value("Carol's balance"), '1 ETH')
      assert.equal(await value('The contract holds'), '10 ETH') // 10 deposited and 1 bond, less Carol's 1.
      await press('Withdraw again')
      await last('nothing to withdraw')
      return 'no'
    },
    'roll-fraud': async () => {
      await press('Post a batch with a false root')
      await press('Recompute it yourself')
      assert.equal(await w.getByText('Differs', { exact: true }).count(), 2)
      await press('Challenge 1')
      await last('the root is correct')
      assert.equal(await value('Batches on the chain'), '1')
      await press('Challenge 2')
      await last('Done')
      assert.equal(await value('Batches on the chain'), '0')
      assert.equal(await value("Of which the sequencer's bond"), '0 ETH')
      return 1
    },
    'roll-unwatched': async () => {
      await press('Post a false root and let nobody look')
      assert.match(await rows.nth(1).innerText(), /the window is over/)
      assert.equal(await value('The contract holds'), '1 ETH')
      await press('Let Alice try to withdraw')
      await last('nothing to withdraw')
      return 5 + 3 + 2 + 0
    },
  }
  /** Gas an account paid for the transactions it sent itself. */
  async function spent(account) {
    const head = Number(await chain('eth_blockNumber'))
    let fees = 0n
    for (let n = head; n > head - 3; n--) {
      for (const hash of (await chain('eth_getBlockByNumber', `0x${n.toString(16)}`, false)).transactions) {
        const r = await chain('eth_getTransactionReceipt', hash)
        if (r.from.toLowerCase() === account.toLowerCase()) fees += BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice)
      }
    }
    return fees
  }

  for (const lesson of lessons) {
    await panel.locator('.learn-nav button', { hasText: lesson.title }).click()
    for (const [i, s] of lesson.steps.entries()) {
      await panel.locator('.learn-steps button').nth(i).click()
      await until(async () => (await panel.locator('.learn-step h3').first().innerText()) === s.title, s.title)
      const want = await play[s.widget.view]()
      await clean(s.title)
      await answer(s, want)
      await shot(`${lesson.id}-${i}`)
      if (process.env.SHOTS) {
        await panel.locator('.learn-main').evaluate((e) => e.scrollTo(0, e.scrollHeight))
        await shot(`${lesson.id}-${i}-end`)
      }
    }
    step(lesson.title)
  }

  // A narrow window: nothing may scroll sideways.
  await page.setViewportSize({ width: 560, height: 900 })
  await inPage(() => window.studio.openPanel('learn'))
  for (const [lesson, i] of [['A small optimistic rollup', 2], ['Accounts made of code', 2]]) {
    await panel.locator('select').first().selectOption({ label: await panel.locator('select option', { hasText: lesson }).innerText() })
    await panel.locator('.learn-steps button').nth(i).click()
    if (i === 2 && lesson.startsWith('A small')) { await press('Post a batch with a false root'); await press('Recompute it yourself') } else await press('Try three payments of 0.4 ETH')
    const over = await panel.locator('.learn-main').evaluate((e) => e.scrollWidth - e.clientWidth)
    await panel.locator('.acc-log').first().scrollIntoViewIfNeeded()
    await shot(`narrow-${lesson.split(' ')[0]}`)
    assert.ok(over <= 1, `${lesson}: ${over}px too wide at this width`)
  }
  step('narrow panel')
})
