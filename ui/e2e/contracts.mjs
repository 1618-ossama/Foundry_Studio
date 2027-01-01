// Contract console, calldata tools, the whole Cast catalogue and the architecture graph.
import { assert, flat, step, until, withStudio } from './harness.mjs'

const KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const BOB = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'

await withStudio(async ({ page, open, project, node, inPage, app }) => {
  await project('starter')
  await node()
  const alice = await inPage(() => window.studio.get().accounts[0])

  const p = await open('interact')
  const contract = p.locator('select').first()
  const card = (name) => p.locator('.interact-fn', { has: page.locator('.interact-fn-head b', { hasText: new RegExp(`^${name}$`) }) })
  const expand = async (name) => { const c = card(name); await c.locator('.interact-fn-head').click(); return c }
  await contract.selectOption('p:Vault')
  await p.getByRole('button', { name: 'Deploy Vault' }).click()
  const deposit = await expand('deposit')
  await deposit.getByLabel('Value to send').fill('2 ether')
  await deposit.getByRole('button', { name: 'Send', exact: true }).click()
  await deposit.getByText('Success').waitFor()
  // Since Glamsterdam, the ETH that moves is an event of its own.
  assert.match(await flat(deposit.locator('.interact-event', { hasText: 'Deposited' })), /Deposited .*account: 0xf39F.*amount: 2000000000000000000/)
  const balance = await expand('balanceOf')
  await balance.getByRole('textbox').fill(alice)
  await balance.getByRole('button', { name: 'Call' }).click()
  await balance.getByText('2000000000000000000').waitFor()
  step('deploy, payable call, event, read')

  const withdraw = await expand('withdraw')
  await withdraw.getByRole('button', { name: 'Send', exact: true }).click()
  await withdraw.getByText('Required').waitFor()
  await withdraw.getByLabel('amount (uint256)').fill('5 ether')
  const block = () => app((c) => c.rpc('eth_blockNumber'))
  const before = await block()
  await withdraw.getByRole('button', { name: 'Send', exact: true }).click()
  await withdraw.getByText('Reverted: InsufficientBalance(2000000000000000000, 5000000000000000000)').first().waitFor()
  assert.equal(await block(), before, 'a call that would revert must not be mined')
  await withdraw.getByRole('button', { name: 'Send anyway' }).click()
  await withdraw.getByText('Reverted', { exact: true }).waitFor()
  assert.notEqual(await block(), before)
  await withdraw.getByRole('button', { name: 'Open transaction' }).click()
  await page.locator('[data-panel="transaction"]').getByText('InsufficientBalance').first().waitFor()
  step('reverts are explained, and mined only on request')

  await open('interact')
  const address = await p.locator('.interact-instances button').first().getAttribute('title')
  await inPage(() => window.studio.set({ labels: {} }))
  await p.getByLabel('Attach Vault at address').fill(`0x${'11'.repeat(20)}`)
  await p.getByRole('button', { name: 'Attach' }).click()
  await p.getByText('No code at that address').waitFor()
  await p.getByLabel('Attach Vault at address').fill(address)
  await p.getByRole('button', { name: 'Attach' }).click()
  await p.locator('.interact-instances li').waitFor()
  step('attach to an address')

  // A proxy attached as what stands behind it keeps that name, although its code says otherwise.
  await contract.selectOption('l:Proxy')
  await p.getByRole('button', { name: 'Deploy Proxy' }).click()
  await p.locator('.interact-instances button', { hasText: 'Proxy' }).waitFor()
  const proxy = await p.locator('.interact-instances button', { hasText: 'Proxy' }).getAttribute('title')
  const deployed = await app(async (c) => (await c.getBlock('latest')).transactions[0].hash)
  await contract.selectOption('l:Logic')
  await p.getByLabel('Attach Logic at address').fill(proxy)
  await p.getByRole('button', { name: 'Attach' }).click()
  const attached = p.locator(`.interact-instances button[title="${proxy}"]`)
  await until(async () => /^Logic/.test(await attached.innerText()), 'the attached name')
  // Both of these look at the code of every address they show.
  await inPage((h) => window.studio.openTx(h), deployed)
  const shownTx = page.locator('[data-panel="transaction"]')
  await shownTx.locator('.tx-head').getByTitle(deployed).waitFor()
  await until(async () => /creates.*Logic/s.test(await flat(shownTx.locator('.tx-head'))), 'the name in the transaction')
  const blocks = await open('chain')
  await blocks.getByRole('tab', { name: 'Accounts' }).click()
  const row = blocks.locator('tbody tr', { has: page.locator(`.hash[title^="${proxy}"]`) })
  // The row says what the code is; the name beside the address says what the user called it.
  await row.getByText('Contract · Proxy').waitFor()
  assert.match(await flat(row), /^Logic/)
  await open('interact')
  assert.equal((await inPage((a) => window.studio.get().labels[a].name, proxy)), 'Logic')
  assert.match(await attached.innerText(), /^Logic/)
  step('a name given by hand stays')

  await contract.selectOption('l:Token')
  await p.getByLabel('name_ (string)').fill('My Token')
  await p.getByLabel('symbol_ (string)').fill('MTK')
  await p.getByRole('button', { name: 'Deploy Token' }).click()
  await p.locator('.interact-fn-head', { hasText: 'symbol' }).waitFor()
  await expand('symbol')
  await card('symbol').getByRole('button', { name: 'Call' }).click()
  await p.getByText('"MTK"').waitFor()
  await p.getByRole('tab', { name: 'Calldata' }).click()
  await p.getByRole('tab', { name: 'Encode' }).click()
  await p.locator('select:visible').last().selectOption('transfer(address,uint256)')
  await p.getByLabel('to (address)').fill(BOB)
  await p.getByLabel(/\(uint256\)/).fill('1 ether')
  const data = await p.locator('.output:visible').innerText()
  assert.equal(data, `0xa9059cbb${BOB.slice(2).toLowerCase().padStart(64, '0')}${(10n ** 18n).toString(16).padStart(64, '0')}`)
  await p.getByRole('tab', { name: 'Decode' }).click()
  await p.getByLabel('Hex data').fill(data)
  await p.getByText('from Token').waitFor()
  await p.getByLabel('Kind of data').selectOption('revert')
  await p.getByLabel('Hex data').fill(`0x4e487b71${'11'.padStart(64, '0')}`)
  await p.getByText('Panic(arithmetic overflow)').waitFor()
  await p.getByLabel('Kind of data').selectOption('log')
  await p.getByLabel('Topics, one per line').fill(`${await app((c, s) => c.rpc('web3_sha3', '0x' + [...'Deposited(address,uint256)'].map((x) => x.charCodeAt(0).toString(16)).join('')))}\n0x${'0'.repeat(24)}${'ab'.repeat(20)}`)
  await p.getByLabel('Log data').fill(`0x${'7'.padStart(64, '0')}`)
  await p.getByText('from Vault').waitFor()
  step('encode and decode calldata, reverts and logs')

  // Every catalogue entry, run for real.
  const tx = await app(async (c, s, to) => (await c.send({ from: s.get().accounts[0], to: s.get().accounts[1], value: '0x5' })).transactionHash)
  const call = data
  const commands = {
    'to-wei': [{ Amount: '1.5' }, '1500000000000000000'],
    'from-wei': [{ Wei: '1000000000' }, '0.000000001'],
    'to-hex': [{ Number: '255' }, '0xff'],
    'to-dec': [{ Number: '0xff' }, '255'],
    'format-bytes32-string': [{ String: 'hello' }, '0x68656c6c6f'],
    keccak: [{ Data: 'hello world' }, '0x47173285'],
    sig: [{ Signature: 'transfer(address,uint256)' }, '0xa9059cbb'],
    'sig-event': [{ 'Event signature': 'Transfer(address,address,uint256)' }, '0xddf252ad'],
    index: [{ 'Key type': 'address', Key: alice, 'Mapping slot': '0' }, /0x[0-9a-f]{64}/],
    namehash: [{ Name: 'vitalik.eth' }, '0xee6c4522'],
    'abi-encode': [{ Signature: 'f(string,int256)', 'Arguments (optional)': '"a b" -1' }, /f{64}/],
    calldata: [{ Signature: 'transfer(address,uint256)', 'Arguments (optional)': `${BOB} 7` }, '0xa9059cbb'],
    'decode-calldata': [{ Signature: 'transfer(address,uint256)', Calldata: call }, BOB],
    'decode-abi': [{ Signature: 'balanceOf(address)(uint256)', Data: `0x${'2a'.padStart(64, '0')}` }, '42'],
    block: [{}, 'gasLimit'],
    tx: [{ 'Transaction hash': tx }, tx],
    receipt: [{ 'Transaction hash': tx }, 'gasUsed'],
    balance: [{ Address: BOB }, '10000000000000000000005'],
    nonce: [{ Address: BOB }, '0'],
    code: [{ Address: address }, '0x60'],
    storage: [{ Address: address, Slot: '1' }, (2n * 10n ** 18n).toString(16)],
    logs: [{ 'From block (optional)': '0' }, address],
    call: [{ To: address, Signature: 'totalDeposits()(uint256)' }, '2000000000000000000'],
    estimate: [{ To: address, 'Signature (optional)': 'deposit()', 'Value (optional)': '1ether' }, /^\d{5,}$/m],
    run: [{ 'Transaction hash': tx }, /Transaction successfully executed|Gas used/],
    'gas-price': [{}, /^\d+$/m],
    'wallet address': [{ 'Private key (test keys only)': KEY }, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'],
    'compute-address': [{ Deployer: alice, Nonce: '0' }, '0x5FbDB2315678afecb367f032d93F642f64180aa3'],
    create2: [{ Deployer: '0x4e59b44847b379578588920cA78FbF26C0B4956C', 'Salt (32 bytes)': `0x${'1'.padStart(64, '0')}`, 'Init code (optional)': '0x6000' }, /0x[0-9a-fA-F]{40}/],
  }
  const c = await open('cast')
  const names = await inPage(async () => (await import('/src/panels/cast-commands.ts')).COMMANDS.map((x) => x.id))
  assert.deepEqual([...names].sort(), Object.keys(commands).sort(), 'every catalogue entry needs a case here')
  for (const [name, [fields, want]] of Object.entries(commands)) {
    await c.locator('.cast-commands button', { has: page.locator('.mono', { hasText: new RegExp(`^${name}$`) }) }).click()
    for (const [label, value] of Object.entries(fields)) await c.locator('.field', { has: page.locator('.field-label', { hasText: new RegExp(`^${label.replace(/[()]/g, '\\$&')}$`) }) }).locator('input').fill(value)
    const runs = await c.locator('.cast-entry').count()
    await c.getByRole('button', { name: 'Run', exact: true }).click()
    await until(async () => (await c.locator('.cast-entry').count()) === runs + 1, `cast ${name} to finish`)
    const out = await c.locator('.cast-entry').first().innerText()
    assert.ok(out.startsWith('OK') && (want instanceof RegExp ? want.test(out) : out.toLowerCase().includes(want.toLowerCase())), `cast ${name}: ${out.slice(0, 400)}`)
  }
  await c.getByRole('tab', { name: 'Raw arguments' }).click()
  await c.getByLabel('Arguments to cast').fill('keccak "a')
  await c.getByText('Unclosed').waitFor()
  await c.getByLabel('Arguments to cast').fill('cast to-unit 1ether gwei; touch /tmp/never')
  await c.getByRole('button', { name: 'Run', exact: true }).click()
  await c.locator('.cast-entry').first().getByText('Failed').waitFor()
  step(`all ${names.length} cast commands, and no shell behind them`)

  await inPage(() => window.studio.openPanel('architecture'))
  const a = await open('architecture')
  await a.getByText('Tests and scripts').click()
  await a.locator('.gnode', { hasText: 'VaultHandler' }).click()
  await a.locator('.arch-relation', { hasText: 'References' }).getByRole('button', { name: 'Vault', exact: true }).waitFor()
  await a.getByRole('button', { name: 'Open source' }).click()
  const ed = page.locator('[data-panel="editor"]')
  // Forge compiles a rewritten version of this file; the line must still be the one on disk.
  await until(async () => (await flat(ed.locator('.view-line', { hasText: 'contract VaultHandler' }).first())).includes('VaultHandler'), 'the handler to be revealed')
  await until(async () => /contract VaultHandler/.test(await inPage(async () => {
    const { monaco } = await import('/src/panels/editor-monaco.ts')
    const e = monaco.editor.getEditors()[0]
    return e.getModel()?.getLineContent(e.getPosition().lineNumber) ?? ''
  })), 'the cursor to be on the declaration')
  step('architecture opens the right line of a test file')
})
