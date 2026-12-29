// The challenges about Bitcoin scripts: spending the coin, fixing the script, stepping through both,
// time locks, hints, the solution and starting over. Needs neither Foundry nor Bitcoin Core.
import { assert, flat, step, until, withStudio } from './harness.mjs'

// Written here, not read from the challenge: what a player would work out.
const COURIER_FIX = `OP_IF
    OP_SHA256 <sha256:secret> OP_EQUALVERIFY
    <pub:bob> OP_CHECKSIG   # only Bob
OP_ELSE
    900500 OP_CHECKLOCKTIMEVERIFY OP_DROP
    <pub:alice> OP_CHECKSIG
OP_ENDIF`
const ANY_KEY = COURIER_FIX.replace('<pub:bob> OP_CHECKSIG   # only Bob', 'OP_CHECKSIG')
/** Only the low 16 bits of a relative lock count blocks. */
const HEIR_BLOCKS = 105120 % 65536

await withStudio(async ({ page, open, rpc, shot }) => {
  const c = await open('challenges')
  const stage = (name) => c.getByRole('region', { name, exact: true })
  const shows = (name, expected) => until(async () => expected.test(await flat(stage(name))), `${name}: ${expected}`)
  const check = async (name, expected) => {
    await stage(name).getByRole('button', { name: /^Check my/ }).click()
    await shows(name, expected)
  }
  const unlock = (text) => c.getByRole('textbox', { name: /^Unlocking data/ }).fill(text)
  const script = c.getByRole('textbox', { name: /^Fixed locking script/ })
  const pick = async (title) => {
    await c.locator('.learn-nav button', { hasText: title }).click()
    await c.getByRole('heading', { name: title, exact: true }).waitFor()
  }
  const noErrors = async () => assert.equal(await page.locator('.error-box').count(), 0, 'an error box')

  await pick('The courier')
  assert.match(await flat(c.locator('.learn-nav button', { hasText: 'The courier' })), /Bitcoin/)
  assert.doesNotMatch(await flat(c.locator('.learn-nav button', { hasText: 'Two doors' })), /Bitcoin/)
  assert.doesNotMatch(await flat(c), /Kind of flaw/)
  assert.equal(await c.getByRole('button', { name: 'Open the challenge' }).count(), 0, 'a script has no project')
  assert.match(await flat(stage('The coin')), /OP_CHECKLOCKTIMEVERIFY.*You know it.*grey|OP_CHECKLOCKTIMEVERIFY.*You know it: the code word/)
  await shot('script-start')
  step('listed beside the contracts, marked, without naming the flaw')

  await check('Exploit', /Not yet/)
  await unlock('<sig:bob> <secret> 1')
  await check('Exploit', /Not yet.*you do not have that key/)
  await unlock("'a guess' 1")
  await check('Exploit', /Not yet.*two different values|Not yet.*did not leave a true value/)
  await unlock('<secret> 1')
  await check('Exploit', /It works/)
  await c.getByText('Kind of flaw: Transaction order').waitFor()
  await noErrors()
  await shot('script-exploited')
  step('wrong answers are explained, and the right one counts')

  await stage('Exploit').getByRole('button', { name: 'Step through it' }).click()
  const s = await open('btc-script')
  await s.getByText('Unlocked', { exact: true }).waitFor()
  await s.getByText('checked against that transaction').waitFor()
  await shot('script-stepped')
  await open('challenges')
  step('the exploit can be stepped through')

  await check('Fix', /It can still be exploited.*It still does its job.*Your own exploit still works/)
  await script.fill(ANY_KEY)
  await check('Fix', /It can still be exploited.*Another way to use the same flaw still works/)
  await script.fill('OP_RETURN')
  await check('Fix', /no longer does everything it did.*Bob claims the coin with the code word/)
  await shot('script-locked-out')
  await script.fill(COURIER_FIX.replace('<pub:bob>', '<pub:you>'))
  await check('Fix', /may not give your own key/)
  await script.fill(COURIER_FIX)
  await check('Fix', /Fixed\. The script does its job, and all \d+ attacks fail/)
  await stage('Fix').getByRole('button', { name: 'Step through it' }).click()
  await open('btc-script')
  await s.getByText('Stays locked', { exact: true }).waitFor()
  await open('challenges')
  await c.locator('.learn-nav button', { hasText: 'The courier' }).getByText('solved').waitFor()
  await noErrors()
  await shot('script-fixed')
  step('wrong fixes are explained, a right one counts, and the exploit now fails when stepped')

  await c.getByRole('button', { name: 'Give me a hint' }).click()
  assert.equal(await c.locator('.chl-hints li').count(), 1)
  await until(async () => {
    const saved = (await rpc('store.get', { key: 'challenges' }))['the-courier']
    return saved?.fix && saved.exploit && saved.draft.script === COURIER_FIX && saved.draft.witness === '<secret> 1'
  }, 'what was written to be kept')
  await pick('The heir')
  await pick('The courier')
  assert.equal(await script.inputValue(), COURIER_FIX)
  await c.getByRole('button', { name: 'Show the solution' }).click()
  await c.getByRole('tab', { name: 'Fixed: script' }).click()
  await c.getByRole('button', { name: 'Start over' }).click()
  await page.getByRole('button', { name: 'Delete my changes' }).click()
  await until(async () => (await c.getByRole('textbox', { name: /^Unlocking data/ }).inputValue()) === '', 'the empty editor')
  assert.match(await script.inputValue(), /The recipient shows the code word/)
  await until(async () => !(await rpc('store.get', { key: 'challenges' }))['the-courier'].draft, 'the draft to be gone')
  assert.match(await flat(c.locator('.learn-nav button', { hasText: 'The courier' })), /solved/, 'what was solved stays solved')
  step('hints, what was written is kept, the solution, and starting over')

  await pick('The heir')
  const sequence = c.getByRole('textbox', { name: /^Sequence/ })
  await unlock('<sig:you> 0')
  await check('Exploit', /Not yet.*time lock/)
  await sequence.fill('105120')
  await check('Exploit', /It works/) // the script and the chain both read the low 16 bits only
  await sequence.fill(String(HEIR_BLOCKS - 1))
  await check('Exploit', /Not yet.*time lock/)
  // A coin 40,000 blocks old is 40,001 blocks old in the next block, and no older.
  await sequence.fill('40001')
  await check('Exploit', /It works/)
  await sequence.fill('40002')
  await check('Exploit', /Not yet.*40002 blocks old/)
  await sequence.fill(String(HEIR_BLOCKS))
  await c.getByRole('textbox', { name: /^Lock time/ }).fill('940001')
  await check('Exploit', /Not yet.*lock time 940001 has not passed/)
  await c.getByRole('textbox', { name: /^Lock time/ }).fill('0')
  await check('Exploit', /It works/)
  await noErrors()
  await shot('script-time')
  step('lock time and sequence are part of the attempt')

  await page.setViewportSize({ width: 760, height: 900 })
  await open('challenges')
  const wide = await c.locator('.learn-main').evaluate((e) => e.scrollWidth - e.clientWidth)
  assert.ok(wide <= 1, `sideways scrolling by ${wide} px`)
  await shot('script-narrow')
  step('fits a narrow window')
})
