// Runs every step of every lesson, and the consensus panel.
import { assert, flat, sinceGlamsterdam, step, until, withStudio } from './harness.mjs'

async function lessons({ page, rpc, open, node, inPage }, only) {
  await node()
  const panel = await open('learn')
  const all = await inPage(async () => (await import('/src/panels/learn-lessons.ts')).LESSONS.filter((l) => !l.steps.some((s) => s.widget?.kind === 'lab'))) // those have suites of their own
  const automine = () => rpc('rpc.call', { method: 'anvil_getAutomine' })
  // Answers that follow from the text of the lesson; the app itself never stores any.
  const expected = {
    'hashes/0': 32, 'hashes/1': 2 ** 16, 'signatures/1': 'other', 'signatures/2': 123456789, 'seed-phrases/0': 128, 'seed-phrases/2': 'yes',
    'merkle/0': 3, 'merkle/1': 'yes', 'blocks/0': 43, 'blocks/1': 3,
    'stack-machine/0': 5, 'stack-machine/1': 7, 'stack-machine/2': 15, 'memory-storage/1': 1,
    'storage-layout/0': 9n * 2n ** 128n + 7n, 'storage-layout/1': 1, 'storage-layout/2': 54 * 2 + 1,
    'execution/0': 1, 'abi/0': '0xa9059cbb', 'abi/1': 96, 'gas-patterns/0': 'SumUnchecked', 'delegatecall/0': 9,
    'reentrancy/0': 0, 'reentrancy/1': 5n * 10n ** 18n, 'tx-origin/0': 0, 'tx-origin/1': 'revert', 'tx-lifecycle/0': 1,
    'amm/0': 'grows',
  }
  // The base cost, cold and warm SLOAD, cold and warm BALANCE, and the pushes and pops around them.
  const cost = (base, cold) => base + (2 + 2100 + 2) + (2 + 100 + 2) + (3 + cold + 2) + (3 + 100 + 2)
  expected['gas/0'] = (await sinceGlamsterdam(rpc)) ? cost(15_000, 3000) : cost(21_000, 2600)
  for (const lesson of all.filter((_, i) => i % 2 === only)) {
    await panel.locator('.learn-nav button', { hasText: lesson.title }).click()
    for (const [i, s] of lesson.steps.entries()) {
      const at = `${lesson.id}/${i}`
      const w = panel.locator('.learn-widget')
      const press = async (button) => { await button.click(); await until(async () => !(await w.locator('[aria-busy=true]').count()), `${at} to finish`, 60_000) }
      await panel.locator('.learn-steps button').nth(i).click()
      await until(async () => (await panel.locator('.learn-step h3').first().innerText()) === s.title, at)
      const kind = s.widget?.kind
      if (kind === 'program') {
        await press(w.getByRole('button', { name: 'Run', exact: true }))
        await w.locator('.learn-stepper').waitFor()
      } else if (kind === 'contract') {
        await press(w.getByRole('button', { name: 'Deploy', exact: true }))
        const calls = w.locator('.learn-call button')
        await calls.first().waitFor()
        for (let n = 0; n < (await calls.count()); n++) await press(calls.nth(n))
      } else if (kind === 'compare') {
        await press(w.getByRole('button', { name: 'Deploy and compare' }))
      } else if (kind === 'abi') {
        await press(w.getByRole('button', { name: 'Verify with cast' }))
        await w.getByText('identical bytes').waitFor()
      } else if (kind === 'cast') {
        for (const c of s.widget.commands) await press(w.getByRole('button', { name: c.title, exact: true }))
        assert.equal(await w.getByText('Exit code 0').count(), s.widget.commands.length, at)
      } else if (kind === 'forge') {
        const command = w.getByRole('button', { name: s.widget.commands[0].title, exact: true })
        const prepare = w.getByRole('button', { name: /lesson project/ })
        await until(async () => (await prepare.count()) || (await command.isEnabled()), at)
        if (await prepare.count()) await press(prepare)
        await until(() => command.isEnabled(), `${at} to be ready`, 40_000)
        await press(command)
        await w.getByText('Exit code 0').waitFor()
      } else if (kind === 'lifecycle') {
        const hold = w.getByRole('button', { name: 'Send with automine off' })
        await press(hold)
        assert.equal(await automine(), false)
        await press(w.getByRole('button', { name: 'Mine a block' }))
        await w.getByText('Fee paid').waitFor()
        assert.equal(await automine(), true)
        await press(hold)
        await panel.locator('.learn-steps button').nth(1).click()
        await until(automine, 'automine to be restored on leaving')
        await panel.locator('.learn-steps button').nth(0).click()
        await press(hold)
        await press(w.getByRole('button', { name: 'Mine a block' }))
      } else if (kind === 'foundation') {
        await press(w.locator('button.primary').first())
        if (s.widget.view === 'merkle') {
          await w.getByRole('button', { name: 'Check the root with cast' }).click()
          await w.getByText('cast keccak gives the same root').waitFor()
          assert.deepEqual(await w.locator('.learn-tree > div').last().locator('button').allInnerTexts(), ['Alice 10', 'Bob 20', 'Carol 30', 'Dave 40', 'Erin 50', 'Frank 60', 'Grace 70', 'Heidi 80'])
          await w.getByRole('button', { name: 'Erin 50' }).click()
          assert.equal(await w.locator('.learn-tree .proof').count(), 3)
          await w.getByText('Leads to the root', { exact: true }).waitFor()
          await w.getByLabel('Claimed leaf').fill('Alice 1000')
          await w.getByText('Does not lead to the root').waitFor()
        } else if (s.widget.view === 'chain') {
          await until(async () => (await w.getByText('Linked, with work').count()) === 4, `${at} to be mined`)
          await w.getByLabel('Content of block 1').fill('Alice pays Mallory 1')
          assert.equal(await w.getByText('Work is missing').count(), 3, 'every later block lost its work')
          await press(w.getByRole('button', { name: 'Mine again what is broken' }))
          await until(async () => (await w.getByText('Linked, with work').count()) === 4, `${at} to be mined again`)
        }
      } else if (kind === 'consensus') {
        await w.getByRole('button', { name: 'Open the consensus model' }).waitFor()
      }
      assert.deepEqual(await w.locator('.error-box').allInnerTexts(), [], at)
      if (s.check) {
        await panel.locator('.learn-check input').fill('0')
        const observed = await panel.locator('.learn-check [role=status] code').innerText()
        if (at in expected) {
          const want = expected[at]
          assert.ok(typeof want === 'string' ? observed === want : BigInt(observed) === BigInt(want), `${at}: ${s.check.question} gave ${observed}, expected ${want}`)
          await panel.locator('.learn-check input').fill(String(want))
          await panel.getByText('Matches the run').waitFor()
        }
      }
    }
    step(lesson.title)
  }
  if (only) return
  await panel.locator('.learn-nav button', { hasText: 'The stack machine' }).click()
  await panel.getByRole('button', { name: 'Open in debugger' }).click()
  await page.locator('[data-panel="debugger"] .dbg-summary', { hasText: 'returns' }).waitFor()
  step('programs open in the debugger')
}

async function consensus({ open }) {
  const panel = await open('consensus')
  const stat = async (label) => Number(await panel.locator('.stat', { hasText: label }).locator('strong').innerText())
  const play = async (id, epochs) => {
    await panel.getByLabel('Scenario').selectOption(id)
    for (let i = 0; i < epochs; i++) await panel.getByRole('button', { name: 'Step epoch' }).click()
  }
  await play('healthy', 5)
  assert.ok((await stat('Finalised epoch')) >= 3)
  await play('offline', 6)
  assert.equal(await stat('Finalised epoch'), 0, 'no finality with 40% offline')
  assert.ok((await stat('Blocks')) > 20, 'but blocks keep coming')
  await play('partition', 5)
  const stalled = await stat('Finalised epoch')
  for (let i = 0; i < 4; i++) await panel.getByRole('button', { name: 'Step epoch' }).click()
  assert.ok((await stat('Finalised epoch')) > stalled, 'finality resumes once healed')
  await panel.locator('.consensus-block').nth(3).click()
  await panel.getByText('Fork-choice weight').waitFor()
  await panel.getByRole('button', { name: 'Start Anvil' }).click()
  await panel.getByRole('button', { name: 'Mine 3 blocks' }).click()
  await panel.getByRole('button', { name: 'Reorg them' }).click()
  await panel.getByText('after the reorg').first().waitFor()
  const table = await flat(panel.locator('table').last())
  assert.equal(table.match(/dropped/g).length, 3)
  assert.equal(table.match(/changed/g).length, 3)
  step('consensus model, and a real reorg')
}

await Promise.all([withStudio((h) => lessons(h, 0)), withStudio((h) => lessons(h, 1)), withStudio(consensus)])
