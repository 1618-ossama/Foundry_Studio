// The question whether a project may run: when it is put, what it says, and what each answer does.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, flat, step, until, withStudio } from './harness.mjs'

await withStudio(async ({ page, open, rpc, inPage, project, shot, dir }) => {
  const own = join(dir, 'own'), mark = join(dir, 'ran')
  mkdirSync(join(own, 'src'), { recursive: true })
  writeFileSync(join(own, 'compiler'), `#!/bin/sh\ntouch ${mark}\nexit 1\n`, { mode: 0o755 })
  writeFileSync(join(own, 'foundry.toml'), '[profile.default]\nsolc = "./compiler"\nffi = true\nfs_permissions = [{ access = "write", path = "/" }]\n')
  writeFileSync(join(own, 'src/A.sol'), 'pragma solidity ^0.8.20; contract A {}\n')
  const dialog = page.getByRole('dialog', { name: 'Do you trust this project?' })
  const badge = page.getByRole('button', { name: 'Not trusted' })
  const opened = async (path) => { await inPage((p) => window.studio.openProject(p), path); await until(() => inPage(() => window.studio.get().trust !== null), 'what it may do') }

  await opened(own)
  await badge.waitFor()
  assert.equal(await dialog.count(), 0, 'opening asks nothing')
  // Saving builds, but does not ask.
  await inPage(() => window.studio.openFile('src/A.sol'))
  const ed = await open('editor')
  await ed.locator('.view-line').first().click()
  await page.keyboard.type('// edited\n')
  await page.keyboard.press('Control+s')
  await page.getByText('Saved, not built').waitFor()
  assert.ok(readFileSync(join(own, 'src/A.sol'), 'utf8').includes('edited') && !existsSync(mark) && !(await dialog.count()))
  step('opening and saving run nothing and ask nothing')

  await page.keyboard.press('Control+b')
  await dialog.waitFor()
  assert.match(await flat(dialog), /more than usual.*a program of its own choice: .*compiler.*start any program.*write files in \//)
  await shot('trust-question')
  assert.equal(await dialog.getByRole('button', { name: 'Do not run it' }).evaluate((b) => b === document.activeElement), true, 'Enter must not say yes')
  await page.keyboard.press('Enter')
  await page.getByText('Nothing of this project is run until you trust it').first().waitFor()
  assert.ok(!existsSync(mark) && !(await dialog.count()))
  // Opening Chisel would compile, too.
  const chisel = await open('chisel')
  // For a second the answer covers whatever else is refused.
  await until(async () => (await dialog.count()) || (await chisel.getByRole('button', { name: 'Try again' }).click({ timeout: 500 }), false), 'the question for Chisel')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.ok(!existsSync(mark))
  step('no means no, also for the REPL')

  // A shell would open in the folder of the project. A no covers what is refused right after it.
  await page.waitForTimeout(1100)
  const term = await open('terminal')
  await dialog.waitFor()
  await dialog.getByRole('button', { name: 'Do not run it' }).click()
  await term.getByRole('button', { name: 'Open in home folder' }).click()
  await term.getByRole('tab', { name: 'Shell 1 (home)' }).waitFor()
  // What the shell prints is not what was typed.
  await term.locator('.xterm-screen').click()
  await page.keyboard.type('test "$PWD" = "$HOME" && echo at-$((40+2))\n')
  await until(async () => (await term.locator('.xterm-rows').innerText()).includes('at-42'), 'a shell in the home folder')
  assert.equal(await dialog.count(), 0)
  await page.waitForTimeout(1100)
  await term.getByRole('button', { name: 'New shell' }).click()
  await dialog.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  step('a terminal asks first, and offers the home folder instead')

  await badge.click()
  await dialog.getByRole('button', { name: 'Trust and continue' }).click()
  await badge.waitFor({ state: 'detached' })
  assert.ok(!existsSync(mark), 'the question alone runs nothing')
  await page.keyboard.press('Control+b')
  await until(() => existsSync(mark), 'the compiler to run once it is trusted')
  step('yes is remembered, and the action goes on')

  // One the app made, and a copy of it that says nothing unusual.
  const root = await project('starter'), copy = join(dir, 'copy')
  assert.equal(await badge.count(), 0)
  cpSync(root, copy, { recursive: true })
  await opened(copy)
  await page.getByRole('button', { name: 'Build', exact: true }).first().click()
  await dialog.waitFor()
  assert.doesNotMatch(await flat(dialog), /more than usual/)
  await dialog.getByRole('button', { name: 'Trust and continue' }).click()
  await until(() => inPage(() => window.studio.get().contracts.some((c) => c.name === 'Vault')), 'the build that was asked for', 60_000)
  // It gains a power behind the user's back.
  writeFileSync(join(copy, 'foundry.toml'), readFileSync(join(copy, 'foundry.toml'), 'utf8').replace('src = ', 'ffi = true\nsrc = '))
  const refused = await rpc('forge.build').then(() => 'ran', (e) => e.message)
  assert.match(refused, /until you trust it/)
  await page.getByRole('button', { name: 'Build', exact: true }).first().click()
  await dialog.getByText('start any program').waitFor()
  await dialog.getByRole('button', { name: 'Trust and continue' }).click()
  await badge.waitFor({ state: 'detached' })
  step('a new power is a new question')

  // Forge would empty this folder. A trusted project does not get that, either.
  await until(() => inPage(() => !window.studio.get().building), 'the build to end', 60_000)
  const other = join(dir, 'other'), notes = join(other, 'notes.txt')
  mkdirSync(other)
  writeFileSync(notes, 'keep')
  writeFileSync(join(copy, 'foundry.toml'), readFileSync(join(copy, 'foundry.toml'), 'utf8').replace('out = "out"', 'out = "../other"'))
  await inPage(() => void window.studio.build(true))
  await dialog.getByText('delete everything in a folder that is not its own').waitFor()
  await shot('trust-delete')
  await dialog.getByRole('button', { name: 'Trust and continue' }).click()
  await page.getByText('would first delete everything').first().waitFor()
  assert.ok(existsSync(notes))
  step('a forced rebuild does not empty other folders')
})
