// What a plugin, an experiment file or a project from a stranger must not be able to do.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, step as done, until, withStudio } from './harness.mjs'

await withStudio(async ({ page, open, inPage, dir }) => {
  // --- text from plugins and experiment files cannot add markup of its own
  const book = await open('notebook')
  await inPage(async () => {
    const tag = (t) => `<code>x ${t} </code>\n\n`
    const notes = ['# Shown', tag('<img src=x " onerror="window.owned=1">'), tag('<a href="studio-view://localhost/p/v" ">go</a>'), tag('<meta http-equiv="refresh" content="0;url=studio-view://localhost/p/v" ">'), tag('<form action=x ">'), '<iframe src="x"></iframe>', '[link](javascript:alert(1))', '`kept`'].join('\n\n')
    const { useNotebook } = await import('/src/panels/notebook-state.ts')
    useNotebook.setState({ notes, reading: true })
  })
  await book.locator('.md h1', { hasText: 'Shown' }).waitFor()
  await page.waitForTimeout(300)
  assert.deepEqual(await book.locator('.md').first().evaluate((el) => [...new Set([...el.querySelectorAll('*')].filter((e) => /^(IMG|A|META|FORM|IFRAME|SCRIPT)$/.test(e.tagName) || [...e.attributes].some((a) => /^on|href|src/.test(a.name))).map((e) => e.outerHTML))]), [])
  assert.equal(await inPage(() => window.owned), undefined)
  assert.equal(await book.locator('.md code', { hasText: 'kept' }).count(), 1)
  await inPage(async () => { const { useNotebook, EMPTY } = await import('/src/panels/notebook-state.ts'); useNotebook.setState(EMPTY) })
  done('markup in untrusted notes is inert')

  // --- a lesson may only build the samples that come with the app
  assert.deepEqual(await inPage(async () => {
    const { validateLesson } = await import('/src/panels/learn-types.ts')
    const lesson = (sample) => ({ id: 'a', title: 'a', topic: 'a', summary: 'a', steps: [{ title: 'a', text: 'a', widget: { kind: 'forge', sample, requires: 'x', commands: [{ title: 'a', args: ['test'] }] } }] })
    return ['starter', '../../plugins/p/x', '/etc', 'a/b', ''].map((s) => { try { validateLesson(lesson(s)); return true } catch { return false } })
  }), [true, false, false, false, false])
  done('a lesson cannot open a project of its own')

})
