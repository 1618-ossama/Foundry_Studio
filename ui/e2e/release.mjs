// Settings shows the third-party notices of the AppImage it runs from, and says so when there are none.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, step, withStudio } from './harness.mjs'

const appdir = mkdtempSync(join(tmpdir(), 'studio-appdir-'))
const doc = join(appdir, 'usr/share/doc/foundry-studio')
mkdirSync(doc, { recursive: true })
writeFileSync(join(doc, 'THIRD-PARTY-NOTICES.txt'), 'Third-party notices for Foundry Studio\nwebkit2gtk 2.50 — LGPL-2 [T1]\n' + 'x'.repeat(400) + '\n' + 'line\n'.repeat(200))

const open_notices = async (open, page) => {
  const panel = await open('settings')
  await panel.getByRole('button', { name: 'Third-party notices' }).click()
  return page.getByRole('dialog', { name: 'Third-party notices' })
}
try {
  for (const width of [1480, 700]) {
    await withStudio(async ({ page, open, shot }) => {
      const dialog = await open_notices(open, page)
      assert.match(await dialog.innerText(), /webkit2gtk 2\.50 — LGPL-2 \[T1\]/)
      // Long lines wrap: the dialog scrolls down, never sideways.
      assert.equal(await dialog.locator('.modal-body').evaluate((e) => e.scrollWidth <= e.clientWidth), true)
      await shot(`release-notices-${width}`)
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
    }, { width, env: { APPDIR: appdir } })
    step(`notices at ${width}px, closed with Escape`)
  }
  await withStudio(async ({ page, open, shot }) => {
    const dialog = await open_notices(open, page)
    assert.match(await dialog.innerText(), /not started from an AppImage/)
    await shot('release-no-notices')
    await dialog.getByRole('button', { name: 'Close' }).click()
  }, { env: { APPDIR: '' } })
  step('development build says where the notices come from')
} finally {
  rmSync(appdir, { recursive: true, force: true })
}
