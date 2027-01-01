// The app on a chain, and in tests, with the rules of the newest network upgrade (Glamsterdam).
import { assert, flat, step, until, withStudio } from './harness.mjs'

const num = (s) => Number(s.replace(/,/g, ''))
/** An account that does not exist yet. */
const NEW = '0x00000000000000000000000000000000000abcde'
const SLOT = 97_920, ACCOUNT = 183_600

async function chain({ page, app, inPage, open, shot }) {
  const n = await open('node')
  await n.getByLabel('Hardfork').selectOption('amsterdam')
  await n.getByText('On mainnet from 26 January 2027').waitFor()
  assert.match(await flat(n), /The code of the largest contract takes 100,282,368/)
  await n.getByLabel('Preset').selectOption({ label: 'Glamsterdam (new rules, blocks of 200M gas)' })
  assert.deepEqual([await n.getByLabel('Hardfork').inputValue(), await n.getByLabel('Block gas limit').inputValue()], ['amsterdam', '200000000'])
  await n.getByRole('button', { name: 'Start', exact: true }).click()
  await n.getByTestId('block').waitFor()
  await until(async () => /Hardfork \| Amsterdam/.test(await flat(n.locator('.stats'))), 'the rules of the node')
  await page.waitForFunction(() => window.studio.get().accounts.length)
  step('a node with the new rules')

  // A deployment: what the steps do not show, and the price of the code.
  const token = await app(async (c, s) => {
    const d = await c.deploy(s.labContract('Token'), ['Coin', 'C', 18].slice(0, s.labContract('Token').abi.find((x) => x.type === 'constructor').inputs.length))
    return { address: d.address, hash: d.receipt.transactionHash, gas: Number(d.receipt.gasUsed), size: (await c.rpc('eth_getCode', d.address, 'latest')).length / 2 - 1 }
  })
  const d = await open('debugger')
  const show = async (target, reason) => {
    await inPage((t) => window.studio.debug(t), target)
    await until(async () => (await d.locator('.dbg-explain').count()) && !(await flat(d)).includes('Tracing…'), reason)
  }
  const explained = () => flat(d.locator('.dbg-explain'))
  const end = async () => { await d.locator('.dbg').first().press('End'); return explained() }
  const opcodes = async () => { const t = d.getByRole('tab', { name: 'Opcodes', exact: true }); if (await t.count()) await t.click() }
  await show({ kind: 'tx', hash: token.hash }, 'the deployment')
  await opcodes()
  const code = token.size * 1530 + 6 * Math.ceil(token.size / 32)
  await until(async () => (await end()).includes(`Storing them as the code of the new contract costs ${code.toLocaleString('en-US')} gas, of which ${(token.size * 1530).toLocaleString('en-US')} for new state`), 'the price of the code')
  const rest = async () => (await flat(d.locator('.dbg-gas'))).match(/([\d,]+) after this step.*?([\d,]+) gas were paid before the first step(.*?)that makes the ([\d,]+) gas/s)
  const paid = await rest()
  assert.equal(num(paid[1]) + num(paid[2]), token.gas, 'the steps and what comes before them are the receipt')
  assert.equal(num(paid[4]), token.gas)
  assert.match(await flat(d.locator('.dbg-gas')), /new code/)
  const state = num((await flat(d.locator('.dbg-summary'))).match(/([\d,]+) of it for new state/)[1])
  assert.equal((state - ACCOUNT - token.size * 1530) % SLOT, 0, `the account, the code and whole slots: ${state}`)
  await shot('upgrade-deployment')
  await d.locator('.dbg-gas').scrollIntoViewIfNeeded()
  await shot('upgrade-gas')
  step('a deployment adds up to its receipt')

  // A first balance is a new slot.
  const sent = await app(async (c, s, token) => {
    const t = { address: token, contract: s.labContract('Token') }, [a, b] = s.get().accounts
    const fund = t.contract.abi.find((f) => f.name === 'mint')
    const r = await c.write(t, 'mint', fund.inputs.length === 2 ? [a, 5n] : [5n], a)
    const second = await c.write(t, 'transfer', [b, 2n], a)
    return { mint: r.transactionHash, transfer: second.transactionHash, gas: Number(second.gasUsed) }
  }, token.address)
  await show({ kind: 'tx', hash: sent.transfer }, 'the transfer')
  await opcodes()
  await d.getByLabel('Jump to').selectOption('write')
  await d.locator('.dbg').first().press('Home')
  await d.getByRole('button', { name: 'Next match' }).click()
  await until(async () => /SSTORE writes .*\(warm, first change in this transaction: 10,100 gas\)/.test(await explained()), 'the changed balance')
  await d.getByRole('button', { name: 'Next match' }).click()
  await until(async () => /SSTORE writes .*a new slot: 108,020 gas, of which 97,920 for new state\)/.test(await explained()), 'the new balance')
  assert.match(await flat(d.locator('.dbg-op.on')), /SSTORE \| 108,020$/)
  const all = await rest()
  assert.equal(num(all[4]), sent.gas)
  assert.match(await flat(d.locator('.dbg-gas')), /New state.*storage.*97,920/s)
  await shot('upgrade-transfer')
  step('a write to a new slot shows all it costs')

  // Instructions of the upgrade, and gas that comes back, in the playground.
  const asm = `${Array.from({ length: 18 }, (_, i) => `PUSH ${i + 1}`).join(' ')}\nDUPN 17\nSWAPN 18\nEXCHANGE 1 2\nSLOTNUM\nPUSH 7 PUSH 1 SSTORE\nPUSH 0 PUSH 1 SSTORE\nPUSH 9 PUSH 2 SSTORE\nPUSH 0 PUSH 0 REVERT`
  await show({ kind: 'code', asm }, 'the playground')
  const at = (text) => until(async () => text.test(await explained()), String(text))
  await d.locator('.dbg').first().press('Home')
  for (let i = 0; i < 18; i++) await d.locator('.dbg').first().press('ArrowRight')
  await at(/^DUPN copies stack item 17 \(2\) to the top$/)
  assert.match(await flat(d.locator('.dbg-op.on')), /DUPN17 \| 3$/)
  assert.equal(await d.locator('.dbg-item', { hasText: 'copied' }).locator('.dbg-idx').innerText(), '16')
  await shot('upgrade-dupn')
  await d.locator('.dbg').first().press('ArrowRight')
  await at(/^SWAPN exchanges 2 on top with 1 at position 19$/)
  await d.locator('.dbg').first().press('ArrowRight')
  await at(/^EXCHANGE exchanges 18 at position 2 with 17 at position 3$/)
  await d.getByRole('button', { name: 'Next match' }).click()
  await d.getByRole('button', { name: 'Next match' }).click()
  await at(/The slot was new in this transaction, so the 97,920 gas for new state come back$/)
  assert.match(await end(), /REVERT undoes this frame's state changes.*97,920 gas paid for new state comes back$/)
  assert.match(await flat(d.locator('.dbg-gas')), /-97,920/)
  step('new instructions, and gas that comes back')

  await d.getByLabel('Example program').selectOption('Deep in the stack (Glamsterdam)')
  await d.getByRole('button', { name: 'Re-run', exact: true }).click()
  await until(async () => /Succeeded.*returns 2$/.test((await flat(d.locator('.dbg-summary'))).replace(/ \| (Compare|Playground|Latest).*/, '')), 'the example of the playground')

  // ETH that moves is an event now, and a new account has its price.
  const paidTo = await app(async (c, s, to) => { const r = await c.send({ from: s.get().accounts[0], to, value: '0xde0b6b3a7640000' }); return { hash: r.transactionHash, gas: Number(r.gasUsed) } }, NEW)
  assert.equal(paidTo.gas, 21_000 + ACCOUNT)
  await inPage((h) => window.studio.openTx(h), paidTo.hash)
  const t = await open('transaction')
  await t.getByRole('tab', { name: /Events/ }).click()
  await until(async () => /Transfer.*ETH.*from.*amount wei \| 1000000000000000000 \(1 ETH\)/s.test(await flat(t)), 'the event of a payment')
  await shot('upgrade-payment')
  await t.getByRole('button', { name: 'Debug opcodes' }).click()
  await until(async () => /charged 204,600 gas\. 183,600 of it pays for the account, which did not exist before/.test(await flat(d)), 'the price of an account')
  const c = await open('chain')
  await until(async () => /Access list/.test(await flat(c.locator('.chain-detail'))), 'the header of a block')
  step('payments, accounts and blocks')

  // Code.
  const b = await open('opcodes')
  await b.getByRole('tab', { name: 'Paste hex' }).click()
  await b.getByLabel('Bytecode (hex)').fill('0xe680e75b60015c')
  await until(async () => /DUPN17.*INVALID_SWAPN.*JUMPDEST.*PUSH1/s.test(await flat(b.locator('.ops-list'))), 'the instructions')
  await b.locator('.ops-row', { hasText: 'DUPN' }).first().click()
  assert.match(await flat(b.locator('.ops-doc')), /Stack item \| 17/)
  await b.getByRole('tab', { name: 'Runtime code' }).click()
  await until(async () => /The limit is 65,536 from Glamsterdam on.*gas to store, .* from Glamsterdam on|24,576 on chains without Glamsterdam/.test(await flat(b.locator('.ops-size'))), 'the limits')
  await shot('upgrade-bytecode')
  step('bytecode')
}

/** What Forge runs: the same code under either rules. */
async function forge({ rpc, app, inPage, open, project, page, shot }) {
  // Instructions that came later say so on a node with older rules.
  await rpc('anvil.start', { hardfork: 'osaka' })
  await page.waitForFunction(() => window.studio.get().accounts.length)
  await inPage(() => window.studio.debug({ kind: 'code', asm: 'PUSH 1\nSLOTNUM' }))
  const old = await open('debugger')
  await old.locator('.dbg-explain').waitFor()
  await old.locator('.dbg').first().press('End')
  await until(async () => /^SLOTNUM fails here: the rules this runs under do not have the instruction yet/.test(await flat(old.locator('.dbg-explain'))), 'the reason')

  // A chain that has the upgrade, for the tests to fork. Its blocks are as small as Anvil makes them.
  const { url } = await rpc('anvil.start', { hardfork: 'amsterdam' })
  await page.waitForFunction((url) => window.studio.get().node.url === url && window.studio.get().accounts.length, url)
  const deploy = (size) => app(async (c, s, size) => {
    const data = `0x61${size.toString(16).padStart(4, '0')}80600a5f395ff3${'00'.repeat(size)}`
    return c.send({ from: s.get().accounts[0], data }).then((r) => Number(r.gasUsed), (e) => e.message)
  }, size)
  assert.ok((await deploy(15_000)) > 15_000 * 1530, 'more than half of a block, and still sent')
  assert.match(await deploy(24_000), /^This needs more than the 30,000,000 gas of a whole block of this node\. Since Glamsterdam, each byte of a contract's code takes 1,530 gas\./)
  step('what an older or a small node cannot do is said in words')

  await project('starter')
  const t = await open('tests')
  const run = async (version, fork = '') => {
    const before = await inPage(() => window.studio.get().runs.length)
    await t.getByLabel('EVM version').fill(version)
    await t.getByLabel('Fork URL').fill(fork)
    await t.getByLabel('Contract filter').fill('^VaultTest$')
    await t.getByRole('button', { name: 'Run tests' }).click()
    await until(() => inPage((n) => window.studio.get().runs.length > n, before), 'the run', 60_000)
    return inPage(() => { const r = window.studio.get().runs.at(-1); return { opts: r.opts, failed: JSON.stringify(r.result).includes('"Failure"') } })
  }
  await t.getByRole('button', { name: /^Conditions/ }).click()
  const plain = await run('', url)
  assert.deepEqual([plain.opts.evmVersion, plain.opts.hardfork, plain.failed], [undefined, undefined, false])
  await t.getByText('These tests ran under the rules of osaka, while the chain they forked has those of amsterdam').waitFor()
  await shot('upgrade-fork')
  const now = await run('amsterdam', url)
  assert.deepEqual([now.opts.evmVersion, now.opts.hardfork, now.failed], [undefined, 'amsterdam', false])
  await until(async () => !(await flat(t)).includes('while the chain they forked'), 'no more to say about the rules')
  step('tests on a fork say which rules they ran under')

  // Steps of a test, whose costs Forge does not record right.
  const opts = { matchTest: '^test_DepositUpdatesBalance\\(', hardfork: 'amsterdam' }
  await inPage((opts) => window.studio.debug({ kind: 'test', name: 'a test', opts, labels: {} }), opts)
  const d = await open('debugger')
  await until(async () => (await d.locator('.dbg-explain').count()) && /of it for new state/.test(await flat(d.locator('.dbg-summary'))), 'the test in the debugger', 60_000)
  const gas = num((await flat(d.locator('.dbg-summary'))).match(/([\d,]+) gas,/)[1])
  await d.locator('.dbg').first().press('End')
  await until(async () => num((await flat(d.locator('.dbg-gas'))).match(/([\d,]+) after this step/)[1]) === gas, 'steps that add up to the gas of the test')
  const o = d.getByRole('tab', { name: 'Opcodes', exact: true })
  if (await o.count()) await o.click()
  await d.getByLabel('Jump to').selectOption('call')
  await d.locator('.dbg').first().press('Home')
  await until(async () => {
    await d.getByRole('button', { name: 'Next match' }).click()
    return /CALL calls Vault .*gas, as Forge runs it as a transaction of its own\)$/.test(await flat(d.locator('.dbg-explain')))
  }, 'the price of a call')
  await shot('upgrade-test')
  step('a test adds up, also where Forge loses count')

  const g = await open('gas')
  await g.getByLabel('EVM version').selectOption('amsterdam')
  await g.getByText('Compilers do not build for amsterdam yet').waitFor()
  await g.getByRole('button', { name: 'Measure gas' }).click()
  await until(async () => /Measured with project optimizer, the rules of amsterdam.*is not exact under these rules for deployments.*% of the 65,536 B limit/s.test(await flat(g)), 'a measurement', 60_000)
  await g.getByRole('tab', { name: 'Compare' }).click()
  assert.deepEqual([await g.getByLabel('Rules before').inputValue(), await g.getByLabel('Rules after').inputValue()], ['osaka', 'amsterdam'])
  await g.getByRole('button', { name: 'Run under both and compare' }).click()
  await until(async () => /osaka \| amsterdam \| Change/i.test((await flat(g)).replace(/\t/g, ' | ')), 'the comparison', 60_000)
  const row = await flat(g.locator('tr', { hasText: 'deposit()' }))
  assert.match(row, /increase/, row)
  await shot('upgrade-compare')
  step('gas before and after the upgrade')

  await inPage(() => window.studio.openPanel('docs', 'learn'))
  const docs = page.locator('[data-panel="docs"]')
  await docs.getByPlaceholder(/search/i).first().fill('DUPN')
  await docs.getByRole('button', { name: 'Network upgrades' }).click()
  await docs.getByText('65,536 and 131,072 bytes').waitFor()
  await shot('upgrade-guide')
  await docs.getByRole('button', { name: 'Opcode reference' }).click()
  await docs.getByLabel('Rules').selectOption('amsterdam')
  await docs.getByLabel('Filter opcodes').fill('create')
  assert.match(await flat(docs.locator('.docs-ops tbody tr').first()), /CREATE.*12000.*183,600 more for the new account/s)
  await docs.getByLabel('Filter opcodes').fill('dupn')
  assert.match(await flat(docs.locator('.docs-ops tbody tr').first()), /DUPN.*new/s)
  await docs.getByLabel('Rules').selectOption('osaka')
  await docs.getByText('No opcode matches').waitFor()
  await docs.getByLabel('Rules').selectOption('amsterdam')
  await docs.getByLabel('Filter opcodes').fill('')
  await shot('upgrade-opcodes')
  step('the opcode reference for both rules')
}

await Promise.all([withStudio(chain), withStudio(forge)])
