// Opening, closing and switching: a panel that was closed stays closed.
import { assert, step, withStudio } from './harness.mjs'

await withStudio(async ({ page, inPage }) => {
  const rail = (name) => page.getByRole('button', { name, exact: true }).first()
  /** Titles of the tabs of the workspace on screen. */
  const tabs = () => inPage(() => [...document.querySelectorAll('.dock')].filter((d) => getComputedStyle(d).visibility === 'visible').flatMap((d) => [...d.querySelectorAll('.dv-tab')].map((t) => t.innerText.trim())))
  const go = async (name) => { await rail(name).click(); await page.waitForTimeout(350); return tabs() }
  const before = {}
  for (const ws of ['Develop', 'Observe', 'Simulate', 'Test', 'Learn']) before[ws] = await go(ws)

  await go('Develop')
  await rail('Settings').click()
  await page.locator('[data-panel="settings"]').waitFor()
  await page.locator('.dv-tab', { hasText: 'Settings' }).locator('.dv-default-tab-action, [class*=action]').first().click()
  await page.locator('[data-panel="settings"]').waitFor({ state: 'detached' })
  for (const ws of ['Observe', 'Simulate', 'Test', 'Learn', 'Develop']) assert.deepEqual(await go(ws), before[ws], `${ws} after closing Settings`)
  step('a closed panel does not come back on the next switch')

  // Opening it again works, also from another workspace and before that one was ever shown.
  await go('Observe')
  await rail('Settings').click()
  await page.locator('[data-panel="settings"]').waitFor()
  assert.ok((await tabs()).includes('Settings'))
  await inPage(() => window.studio.openPanel('gas'))
  await page.locator('[data-panel="gas"]').waitFor()
  // Coming back leaves the tab one was on in front.
  await go('Observe')
  await page.locator('.dv-tab', { hasText: 'Storage' }).first().click()
  await page.locator('[data-panel="storage"]').waitFor()
  await go('Test')
  await go('Observe')
  assert.ok(await page.locator('[data-panel="storage"]').isVisible())
  step('panels open on request, and switching leaves them alone')
})
