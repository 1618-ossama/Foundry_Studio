// The size of text and the time of day: the setting, the keys, what 175 % leaves in sight, and times by
// the system's rules rather than the browser's.
import { assert, step, until, withStudio } from './harness.mjs'

await withStudio(async ({ page, rpc, open, project, node, inPage, shot }) => {
  const zoom = () => inPage(() => document.documentElement.style.zoom || '1')
  const kept = async () => (await rpc('store.get', { key: 'settings' }))?.textSize
  const size = async (percent, what) => {
    await until(async () => (await zoom()) === String(percent / 100) && (await kept()) === percent, `${percent} % ${what}`)
  }

  await rpc('store.set', { key: 'settings', value: { docsFollow: false } })
  const root = await project('starter')
  const settings = await open('settings')
  const select = settings.getByLabel('Text size')
  assert.equal(await select.inputValue(), '100')
  assert.deepEqual(await select.locator('option').allInnerTexts(), ['90 %', '100 %', '110 %', '125 %', '150 %', '175 %'])
  await select.selectOption('175')
  await size(175, 'from the setting')
  await until(async () => (await rpc('store.get', { key: 'settings' })).textSize === 175, 'the size to be saved')
  assert.equal((await rpc('store.get', { key: 'settings' })).docsFollow, false)
  step('the setting changes the size and is kept with the other settings')

  // What the page looks like the moment the app is first drawn.
  await page.addInitScript(() => {
    new MutationObserver((_, o) => {
      if (!document.querySelector('.app')) return
      window.firstZoom = document.documentElement.style.zoom
      o.disconnect()
    }).observe(document, { childList: true, subtree: true })
  })
  await page.reload()
  await page.waitForSelector('.dock .panel')
  assert.equal(await inPage(() => window.firstZoom), '1.75')
  await until(async () => (await (await open('settings')).getByLabel('Text size').inputValue()) === '175', 'the setting after a reload')
  step('after a reload the first picture already has the size')
  await inPage(async (path) => { await window.studio.adoptProject(await window.studio.call('project.open', { path })); await window.studio.build() }, root)

  for (const [key, percent] of [['Control+0', 100], ['Control+=', 110], ['Control+Shift+Equal', 125], ['Control+NumpadAdd', 150], ['Control+-', 125], ['Control+NumpadSubtract', 110], ['Control+Numpad0', 100], ['Control+-', 90], ['Control+-', 90]]) {
    await page.keyboard.press(key)
    await size(percent, `after ${key}`)
  }
  for (let i = 0; i < 8; i++) await page.keyboard.press('Control+=')
  await size(175, 'after many quick presses')
  await page.keyboard.press('Control+0')
  await size(100, 'after Ctrl+0')
  step('the keys step through the sizes, stop at both ends and add up when pressed quickly')

  const terminal = await open('terminal')
  await terminal.locator('.xterm-rows').filter({ hasText: /\S/ }).waitFor()
  await terminal.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type('echo size')
  await until(async () => (await terminal.locator('.xterm-rows').innerText()).includes('echo size'), 'the typed text')
  await page.keyboard.press('Control+=')
  await size(110, 'from the terminal')
  await page.keyboard.press('Control+-')
  await size(100, 'from the terminal, back')
  await page.keyboard.type('d')
  // Had the shell got the keys, something would stand between the two.
  await until(async () => (await terminal.locator('.xterm-rows').innerText()).includes('echo sized'), 'an untouched command line')
  await inPage(() => window.studio.openFile('src/Vault.sol'))
  const editor = await open('editor')
  await editor.locator('.view-lines').click()
  await page.keyboard.press('Control+=')
  await size(110, 'from the editor')
  await page.keyboard.press('Control+0')
  await size(100, 'from the editor, back')
  step('the keys work in the terminal and in the editor')

  // In the app the webview is zoomed, which leaves the page less room. A smaller window is the same thing,
  // and unlike CSS zoom also tells that to media queries and to lengths in vh.
  await node()
  const inSight = async (locator, what) => {
    const box = await locator.boundingBox()
    const { width, height } = page.viewportSize()
    assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 0.5 && box.y + box.height <= height + 0.5, `${what} is cut off: ${JSON.stringify(box)} in ${width} x ${height}`)
    // Nothing that clips it lies over it either.
    assert.ok(await locator.evaluate((e) => { const b = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)) }), `${what} is covered`)
  }
  // 1480 x 920 at 175 %, and the smallest window the app allows, 960 x 600.
  for (const [width, height] of [[846, 526], [549, 343]]) {
    await page.setViewportSize({ width, height })
    for (const name of ['Develop', 'Observe', 'Simulate', 'Test', 'Bitcoin', 'Learn', 'Settings']) await inSight(page.locator('.rail button', { hasText: name }), name)
    await inSight(page.getByRole('button', { name: 'Build', exact: true }).first(), 'Build')
    await inSight(page.locator('.topbar .search'), 'the command palette button')
    await inSight(page.locator('.topbar').getByRole('button', { name: 'Stop' }), 'Stop')
    await inSight(page.locator('.statusbar .build-status'), 'the build state')
    await inPage(() => window.studio.toast('error', 'Something that takes a while to say, so that it has to wrap in a narrow window'))
    await inSight(page.locator('.toast').getByRole('button', { name: 'Dismiss' }), 'Dismiss')
    await page.locator('.toast').getByRole('button', { name: 'Dismiss' }).click()
    const panel = await open('settings')
    await panel.getByLabel('Text size').scrollIntoViewIfNeeded()
    await inSight(panel.getByLabel('Text size'), 'Text size')
    await shot(`size-${width}`)
  }
  await page.setViewportSize({ width: 1480, height: 920 })
  step('at 175 % the rail, the top bar, messages, the status bar and the setting stay in reach')

  // A moment far ahead, so that it is the block's time on screen and not the computer's.
  await rpc('rpc.call', { method: 'evm_mine', params: [Date.UTC(2030, 4, 5, 12) / 1000] })
  const nodePanel = await open('node')
  const blockTime = nodePanel.locator('.stat', { hasText: 'Block time' })
  // The backend runs in Asia/Kolkata, five and a half hours ahead.
  await until(async () => (await blockTime.innerText()).includes('17:30:00'), 'the time by the core')
  step("times follow the core's time zone")

  // A difference no zone has: the browser cannot know it.
  await page.route('**/rpc', (route) => (route.request().postDataJSON().method === 'app.zone' ? route.fulfill({ json: { ok: { first: 0, changes: [[Date.UTC(2030, 0, 1), -570]] } } }) : route.continue()))
  await page.reload()
  await page.waitForSelector('.dock .panel')
  const again = (await open('node')).locator('.stat', { hasText: 'Block time' })
  await until(async () => (await again.innerText()).includes('02:30:00'), 'the time by the stubbed rules')
  assert.match(await again.innerText(), /05\/05\/2030/)
  step('and rules that the browser does not know')
}, { env: { TZ: 'Asia/Kolkata' } })
