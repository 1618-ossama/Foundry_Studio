// The four extra DeFi models (flash loan, vault, concentrated liquidity, stable swap), each checked
// against formulas worked out here, from the textbook rather than from the app or the contracts.
import { assert, step, until, withStudio } from './harness.mjs'

const num = (s) => Number(s.replace(/,/g, ''))
const close = (a, b, tolerance, what) => assert.ok(Math.abs(a - b) <= tolerance, `${what}: ${a} is not ${b}`)
/** Uniswap v2 with a fee. */
const cp = (x, rIn, rOut, fee = 0.003) => (x * (1 - fee) * rOut) / (rIn + x * (1 - fee))

async function models({ page, rpc, open, inPage, shot }) {
  const d = await open('defi')
  const idle = async () => {
    await page.waitForTimeout(150)
    await page.waitForFunction(() => !document.querySelector('[data-panel="defi"] .toolbar .badge'), null, { timeout: 60_000 })
  }
  const panel = () => d.locator('.grow > div:not([hidden])')
  const press = async (name) => { await panel().getByRole('button', { name, exact: true }).click(); await idle() }
  const tab = (name) => d.getByRole('tab', { name, exact: true }).click()
  const field = (label) => panel().getByLabel(label, { exact: false })
  const stat = async (label) => num((await panel().locator('.stat', { hasText: label }).first().locator('strong').innerText()).split(' ')[0])
  const cells = async (table, row) => (await table.locator('tbody tr', { hasText: row }).locator('td').allInnerTexts()).slice(1)
  const narrow = async (name) => {
    // Tall, so that the charts under the fold are in the picture too.
    await page.setViewportSize({ width: 1480, height: 1700 })
    await shot(name)
    await page.setViewportSize({ width: 700, height: 1700 })
    await shot(`${name}-narrow`)
    // No horizontal page scroll at a narrow width.
    assert.equal(await inPage(() => document.documentElement.scrollWidth <= window.innerWidth), true, `${name} scrolls sideways`)
    await page.setViewportSize({ width: 1480, height: 920 })
  }
  await d.getByRole('button', { name: 'Set up lab' }).click()
  await d.getByRole('tab', { name: 'Map' }).waitFor({ timeout: 40_000 })
  await idle()

  // ---- flash loan: pool A 100 WETH / 200,000 USD, pool B 50 WETH / 110,000 USD ----
  await tab('Flash loan')
  await panel().getByText('Nothing deployed yet').waitFor()
  await press('Deploy model')
  assert.equal(await stat('Pool A price'), 2000)
  assert.equal(await stat('Pool B price'), 2200)
  const profit = (x) => cp(cp(x, 200_000, 100), 50, 110_000) - x * 1.0009
  close(num((await d.getByTestId('flash-predicted').innerText()).split(' ')[0]), profit(4000), 1e-3, 'predicted profit')
  const best = Number((await panel().locator('.kv div', { hasText: 'Best size' }).locator('dd').innerText()).replace(/\D/g, ''))
  assert.ok(profit(best) > profit(best - 25) && profit(best) > profit(best + 25), `${best} is not the best size`)

  await press('Try far too much')
  await press('Run flash loan')
  const result = d.getByTestId('flash-result')
  assert.match(await result.innerText(), /Reverted as a whole[\s\S]*could not be repaid/)
  for (const row of ['Pool A price', 'Pool B price', 'Lender USD', 'Bob USD']) {
    const [before, after] = await cells(result, row)
    assert.equal(after, before, `${row} must not change when the loan reverts`)
  }
  await narrow('flash-reverted')

  await field('Borrow (USD)').fill('4000')
  await press('Run flash loan')
  assert.match(await result.innerText(), /Repaid[\s\S]*exactly as predicted/)
  let [before, after] = await cells(result, 'Bob USD')
  close(num(after) - num(before), profit(4000), 1e-3, 'profit received')
  ;[before, after] = await cells(result, 'Lender USD')
  close(num(after) - num(before), 3.6, 1e-3, 'the 0.09% fee')
  // The first trade narrowed the gap: only a smaller loan still pays.
  await field('Borrow (USD)').fill('500')
  await field('Minimum profit').fill('5000')
  await press('Run flash loan')
  assert.match(await result.innerText(), /below your minimum/)
  await narrow('flash')
  step('flash loan: predicted profit, fee, and a revert that changes nothing')

  // ---- vault ----
  await tab('Vault')
  await press('Deploy model')
  await field('Donation (USD)').fill('10000')
  await press('Run attack')
  const attack = d.getByTestId('attack-result')
  // 1 wei buys 1 wei of shares; 10,000 / (10,000 + 1 wei) rounds the victim down to none.
  assert.match(await attack.innerText(), /gains 10,000 USD/)
  assert.match(await attack.locator('.kv div', { hasText: 'Victim can redeem' }).innerText(), /\b0 USD/)
  await narrow('vault-attacked')
  await field('Vault').first().selectOption('guarded')
  await press('Run attack')
  // Offset 3: the attacker has 1,000 share wei, the victim floor(2,000) - 1 = 1,999, and 1,000 are
  // virtual, so the attacker gets 1000/3999 of 20,000 USD back after giving 10,000.
  const lost = 10_000 - (1000 * 20_000) / 3999
  close(num((await attack.innerText()).match(/loses ([\d,.]+) USD/)[1]), lost, 1e-3, 'the attacker’s loss')
  const left = 20_000 - (1000 * 20_000) / 3999
  close(num((await attack.locator('.kv div', { hasText: 'Victim can redeem' }).locator('dd').innerText()).split(' ')[0]), (1999 * left) / 2999, 1e-3, 'the victim’s deposit')
  await narrow('vault-guarded')

  await field('Vault').first().selectOption('naive')
  await press('Redeploy model')
  await field('Deposit (USD)').fill('1000')
  await press('Deposit')
  await field('Yield (USD)').fill('500')
  await press('Add yield')
  close(await stat('Share price'), 1.5, 1e-9, 'share price after yield')
  await field('Deposit (USD)').fill('300')
  await press('Deposit')
  close(await stat('Shares'), 1200, 1e-9, '300 USD buys 200 shares at 1.5')
  close(await stat('Assets'), 1800, 1e-9, 'assets')
  await press('Redeem')
  close(await stat('Assets'), 0, 1e-9, 'redeeming everything empties the vault')
  step('vault: share price, the inflation attack and its fix')

  // ---- concentrated liquidity ----
  await tab('Ranges')
  await press('Deploy model')
  // One position 1800..2200 at 2000, at most 10 WETH and 20,000 USD: the USD limit binds.
  const s = Math.sqrt(2000), sa = Math.sqrt(1800), sb = Math.sqrt(2200)
  const L = Math.min((10 * s * sb) / (sb - s), 20_000 / (s - sa))
  const held = [L * (1 / s - 1 / sb), L * (s - sa)]
  const positions = d.getByTestId('positions')
  const row = await positions.locator('tbody tr').first().locator('td').allInnerTexts()
  close(num(row[1]), held[0], 1e-3, 'WETH in the position')
  close(num(row[2]), held[1], 1e-2, 'USD in the position')
  assert.equal(row[5], `${((2 * s) / (2 * s - sa - 2000 / sb)).toFixed(1)}×`)
  await press('Swap in ranges')
  const next = 1 / (1 / s + (2 * 0.997) / L)
  const range = d.getByTestId('range-result')
  const received = async (label) => num((await range.locator('.kv div', { hasText: label }).locator('dd').innerText()).split(' ')[0])
  close(await received('Received'), L * (s - next), 1e-4, 'received in the range')
  const value = held[0] * 2000 + held[1]
  close(await received('x*y=k of the same value'), cp(2, value / 4000, value / 2), 1e-2, 'the constant-product comparison')
  close(await stat('Price'), next * next, 1e-3, 'price after the swap')
  await press('Add position')
  assert.equal(await positions.locator('tbody tr').count(), 2)
  await narrow('ranges')
  // Far more than the ranges can absorb: only part is taken.
  await field('Amount (WETH)').fill('90')
  await press('Swap in ranges')
  assert.match(await range.innerText(), /ranges ran out/)
  close(await stat('Price'), 1500, 1e-3, 'the price stops at the lowest range end')
  await panel().getByRole('button', { name: 'Remove position 0' }).click()
  await idle()
  assert.equal(await positions.locator('tbody tr').count(), 1)
  step('concentrated liquidity: amounts, efficiency, a swap against x*y=k, running out')

  // ---- stable swap: 1,000,000 of each, A = 100, sell 100,000 ----
  await tab('Stable swap')
  await press('Deploy model')
  // Solve 4A(x+y) + D = 4AD + D^3/(4xy) for y by bisection; D = 2,000,000 when balanced.
  const D = 2_000_000, A = 100, x = 1_100_000
  let lo = 1, hi = D
  for (let i = 0; i < 100; i++) {
    const y = (lo + hi) / 2
    if (4 * A * (x + y) + D - 4 * A * D - D ** 3 / (4 * x * y) > 0) hi = y
    else lo = y
  }
  const stableOut = (1_000_000 - lo) * 0.9996
  const cpOut = cp(100_000, 1_000_000, 1_000_000, 0.0004)
  close(num(await d.getByTestId('stable-quote').innerText()), stableOut, 0.01, 'stable quote')
  close(num(await d.getByTestId('cp-quote').innerText()), cpOut, 0.01, 'constant-product quote')
  await press('Swap in both')
  const traded = d.getByTestId('stable-result')
  const paid = (await traded.locator('p').innerText()).match(/paid ([\d,.]+) USDC, constant product ([\d,.]+):/)
  close(num(paid[1]), stableOut, 0.01, 'stable swap paid')
  close(num(paid[2]), cpOut, 0.01, 'constant product paid')
  assert.deepEqual(await cells(traded, 'Stable pool DAI'), ['1,000,000', '1,100,000'])
  await narrow('stable')
  step('stable swap against constant product')

  // The new contracts' events are decoded, and the map copes with transfers to contracts it omits.
  await tab('Activity')
  const activity = await d.locator('.defi-activity').innerText()
  // The naive and the guarded vault are both "Vault", so the address says which one it was.
  for (const event of [/Flash lender FlashLoan\(/, /Arbitrageur Arbitrage\(/, /Vault( 0x[0-9a-f]{4}…[0-9a-f]{4})? Deposit\(/, /Range pool Swap\([\s\S]*WETH to USD/, /Stable pool Swap\([\s\S]*DAI to USDC/]) assert.match(activity, event)
  await tab('Map')
  await d.locator('.react-flow__node', { hasText: 'AMM pool' }).waitFor()

  await rpc('rpc.call', { method: 'anvil_reset', params: [] })
  await d.getByText('The node was reset').waitFor()
  await d.getByRole('button', { name: 'Set up lab' }).click()
  await d.getByRole('tab', { name: 'Map' }).waitFor({ timeout: 40_000 })
  await idle()
  await tab('Vault')
  await panel().getByText('Nothing deployed yet').waitFor()
  await narrow('vault-empty')
  step('activity, map, and a reset chain drops the models')
}

await withStudio(models)
