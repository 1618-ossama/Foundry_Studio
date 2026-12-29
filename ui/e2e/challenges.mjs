// A challenge from opening it to the solution: wrong answers, right ones, hints, starting over.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, flat, step, until, withStudio } from './harness.mjs'

const source = (path) => readFileSync(join(import.meta.dirname, '../../challenges/two-doors', path), 'utf8')

await withStudio(async ({ page, open, rpc, inPage, shot, dir }) => {
  const c = await open('challenges')
  const root = join(dir, 'data/challenges/two-doors')
  const stage = (name) => c.getByRole('region', { name, exact: true })
  const check = async (name, expected) => {
    await stage(name).getByRole('button', { name: /^Check my/ }).click()
    await until(async () => !(await c.getByRole('status').count()) && expected.test(await flat(stage(name))), `${name}: ${expected}`, 90_000)
  }
  await c.getByRole('button', { name: /^Two doors/ }).first().click()
  // Nothing says what kind of flaw it is before it is found.
  await c.getByRole('heading', { name: 'Two doors' }).waitFor()
  assert.doesNotMatch(await flat(c), /Kind of flaw/)
  assert.equal(await stage('Exploit').getByRole('button', { name: 'Check my exploit' }).isDisabled(), true)
  await c.getByRole('button', { name: 'Open the challenge' }).click()
  // The app goes to the editor with it, so what the panel says is read after coming back.
  await until(() => inPage(() => window.studio.get().contracts.some((x) => x.name === 'Locker')), 'the build', 60_000)
  await open('challenges')
  await c.getByText('It is open as a project').waitFor()
  await shot('challenge-start')
  step('opens as a project and does not name the flaw')

  await check('Exploit', /Not yet.*gained nothing/)
  await c.getByRole('button', { name: 'Give me a hint' }).click()
  assert.equal(await c.locator('.chl-hints li').count(), 1)
  const exploit = source('solution/Exploit.t.sol')
  writeFileSync(join(root, 'test/Exploit.t.sol'), exploit.replace('override {', 'override { vm.deal(attacker, 9 ether);'))
  await check('Exploit', /Not yet.*vm\.deal.*a real attacker does not have/)
  writeFileSync(join(root, 'test/Exploit.t.sol'), 'contract Exploit {')
  await check('Exploit', /does not compile/)
  writeFileSync(join(root, 'test/Exploit.t.sol'), exploit)
  await check('Exploit', /It works/)
  await c.getByText('Kind of flaw: Reentrancy').waitFor()
  await shot('challenge-exploited')
  step('wrong exploits are explained, and a right one counts')

  await check('Fix', /It can still be exploited.*It still does its job.*Your own exploit still works/)
  writeFileSync(join(root, 'src/Locker.sol'), source('wrong/one-door-locked/src/Locker.sol'))
  await check('Fix', /It can still be exploited.*Another way to use the same flaw still works/)
  writeFileSync(join(root, 'src/Locker.sol'), source('project/src/Locker.sol').replace('balanceOf[to] += amount;', 'revert();'))
  await check('Fix', /no longer does everything it did.*a gift can be withdrawn/i)
  await shot('challenge-wrong-fix')
  writeFileSync(join(root, 'src/Locker.sol'), source('solution/src/Locker.sol'))
  await check('Fix', /Fixed\. The contract does its job/)
  await c.locator('.learn-nav button', { hasText: 'Two doors' }).getByText('solved').waitFor()
  await until(async () => (await rpc('store.get', { key: 'challenges' }))['two-doors']?.fix, 'the saved progress')
  step('wrong fixes are explained, and a right one counts')

  await c.getByRole('button', { name: 'Record it as a finding' }).click()
  const a = await open('audit')
  await a.getByRole('heading', { name: 'F-01' }).waitFor()
  await until(() => existsSync(join(root, 'audit/audit.json')), 'the audit file')
  assert.equal(JSON.parse(readFileSync(join(root, 'audit/audit.json'), 'utf8')).issues[0].proof.contract, 'Exploit')
  step('becomes a finding with the exploit as its proof')

  await open('challenges')
  await c.getByRole('button', { name: 'Show the solution' }).click()
  await c.getByText('cross-function reentrancy').waitFor()
  await c.getByRole('tab', { name: 'Fixed: Locker.sol' }).click()
  await shot('challenge-solution')
  await c.getByRole('button', { name: 'Start over' }).click()
  await page.getByRole('button', { name: 'Delete my changes' }).click()
  await until(() => readFileSync(join(root, 'test/Exploit.t.sol'), 'utf8') === source('project/test/Exploit.t.sol'), 'the template')
  assert.equal(readFileSync(join(root, 'src/Locker.sol'), 'utf8'), source('project/src/Locker.sol'))
  await until(() => !existsSync(join(root, 'audit')), 'the audit to be gone')
  await open('audit')
  await a.getByRole('button', { name: 'Start an audit' }).waitFor()
  await open('challenges')
  assert.match(await flat(c.locator('.learn-nav button', { hasText: 'Two doors' })), /solved/, 'what was solved stays solved')
  step('the solution, and starting over')
})
