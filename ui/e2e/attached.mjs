// A node the app did not start: how it is marked, the question before anything is sent to it, and the
// permission a test node can be given. The "real" node is an Anvil behind an endpoint that says it is Geth.
import { spawn } from 'node:child_process'
import { cpSync } from 'node:fs'
import { createServer } from 'node:http'
import { assert, flat, serve, sleep, step, until, withStudio } from './harness.mjs'

/** Passes everything on to `target`, but calls itself `client`, and notes what it was asked to send. */
async function pretend(target, client) {
  const sent = []
  const server = createServer(async (request, response) => {
    const body = JSON.parse(Buffer.concat(await request.toArray()))
    if (/^(eth_send|eth_sign|personal_)/.test(body.method)) sent.push(body.method)
    const answer = body.method === 'web3_clientVersion'
      ? JSON.stringify({ jsonrpc: '2.0', id: body.id, result: client })
      : await (await fetch(target, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).text()
    response.writeHead(200, { 'content-type': 'application/json' }).end(answer)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { sent, host: `127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close() } }
}

await withStudio(async ({ page, rpc, open, inPage, shot }) => {
  const anvil = await serve((port) => spawn('anvil', ['--port', String(port), '--chain-id', '1', '--silent']))
  const geth = await pretend(anvil.url, 'Geth/v1.16.0-stable/linux-amd64')
  try {
    const state = () => inPage(() => window.studio.get())
    const dialog = page.getByRole('dialog', { name: 'Send to this chain?' })
    const no = () => dialog.getByRole('button', { name: 'Do not send' }).click()
    const yes = () => dialog.getByRole('button', { name: 'Send', exact: true }).click()
    const nothingWaits = async () => { await sleep(300); assert.equal(await dialog.count(), 0) }
    const attach = async (url) => {
      const n = await open('node')
      await n.getByPlaceholder(/http/).fill(url)
      await n.getByRole('button', { name: 'Attach' }).click()
      await until(async () => (await state()).node.url === url && (await state()).accounts.length, 'the attached node')
    }
    const detach = async () => {
      await page.getByRole('button', { name: 'Detach' }).click()
      await until(async () => !(await state()).node.running, 'the node to be left')
    }
    const pill = page.locator('header .node-pill')

    // ---- a node that is not a test node
    await attach(`http://${geth.host}/v2/SECRET`)
    await until(async () => /Attached · Ethereum/.test(await pill.innerText()), 'the mark in the header')
    assert.equal(await pill.locator('.badge.warning').count(), 1)
    assert.equal(await pill.getAttribute('title'), `${geth.host} · chain id 1`)
    const { accounts, labels } = await state()
    const [alice, bob] = accounts
    assert.deepEqual([labels[alice.toLowerCase()].name, labels[bob.toLowerCase()].name], ['Account 0', 'Account 1'])
    await shot('attached-header')
    step('marked with the chain, and its accounts have no familiar names')

    const interact = await open('interact')
    await interact.getByLabel('Contract').selectOption('l:Logic')
    const deploy = interact.getByRole('button', { name: 'Deploy Logic' })
    await deploy.click()
    await dialog.waitFor()
    const text = await flat(dialog)
    assert.match(text, /not a test node.*Chain \| Ethereum \(chain id 1\).*Host \| 127\.0\.0\.1:\d+.*Node \| Geth.*Request \| eth_sendTransaction.*From \| Account 0.*To \| A new contract.*Value \| 0 ETH.*bytes of code/s)
    assert.doesNotMatch(text, /SECRET|Do not ask again/)
    await until(async () => /Largest fee \| About 0\.\d+ ETH at most/.test(await flat(dialog)), 'the fee')
    assert.equal(await dialog.getByRole('button', { name: 'Do not send' }).evaluate((b) => b === document.activeElement), true, 'Enter must not send')
    await shot('attached-question')
    await page.keyboard.press('Enter')
    await interact.getByText('Not sent.').waitFor()
    assert.deepEqual(geth.sent, [])
    step('Interact asks, and Enter says no')

    await deploy.click()
    await yes()
    await interact.getByText('Success').waitFor()
    assert.deepEqual(geth.sent, ['eth_sendTransaction'])
    await deploy.click()
    await dialog.waitFor()
    await no()
    assert.equal(geth.sent.length, 1)
    step('a yes sends once, and the next send asks again')

    const cast = await open('cast')
    await cast.getByRole('tab', { name: 'Raw arguments' }).click()
    const command = cast.getByLabel('Arguments to cast')
    // No --rpc-url: it goes where the question says.
    await command.fill(`send ${bob} --value 1ether --from ${alice} --unlocked`)
    await command.press('Control+Enter')
    await dialog.waitFor()
    assert.match(await flat(dialog), /Request \| cast send.*From \| Account 0.*To \| Account 1.*Value \| 1ether.*cast send 0x/s)
    await shot('attached-cast')
    await no()
    await cast.getByText('Not sent.').waitFor()
    assert.equal(geth.sent.length, 1)
    await command.press('Control+Enter')
    await yes()
    await cast.locator('.cast-entry', { hasText: 'OK' }).waitFor()
    assert.equal(geth.sent.length, 2)
    await command.fill('to-wei 1 ether')
    await command.press('Control+Enter')
    await cast.getByText('1000000000000000000', { exact: true }).waitFor()
    await nothingWaits()
    step('cast send asks too; a command that sends nothing does not')

    const learn = await open('learn')
    await learn.locator('.learn-nav button', { hasText: 'Storage layout' }).click()
    await learn.locator('.learn-steps button').first().click()
    await learn.locator('.learn-widget').getByRole('button', { name: 'Deploy', exact: true }).click()
    await dialog.waitFor()
    await no()
    await learn.getByText('Not sent.').waitFor()
    assert.equal(geth.sent.length, 2)
    step('a lesson asks')

    // A plugin view has its own question, and that is the only one.
    const { data_dir } = await rpc('toolchain.status')
    cpSync(new URL('../../examples/plugins/hello-studio', import.meta.url), `${data_dir}/plugins/hello-studio`, { recursive: true })
    await (await open('settings')).getByRole('button', { name: 'Reload' }).click()
    const views = await open('plugins')
    await views.getByRole('button', { name: 'Enable…' }).first().click()
    await page.getByRole('dialog').getByRole('button', { name: 'Enable plugin' }).click()
    await views.getByRole('button', { name: 'Start this view' }).click()
    const view = views.frameLocator('iframe')
    await view.locator('#to').selectOption(bob.toLowerCase())
    await view.getByRole('button', { name: 'Ask to send' }).click()
    const own = page.getByRole('dialog', { name: 'A plugin asks to send a transaction' })
    await own.getByText('Requested by the plugin').waitFor()
    assert.match(await flat(own), /not a test node.*Chain \| Ethereum \(chain id 1\).*Host \| 127/s)
    await shot('attached-plugin')
    await own.getByRole('button', { name: 'Send transaction' }).click()
    await until(() => geth.sent.length === 3, 'what the view asked for')
    await nothingWaits()
    step('one question for a plugin view')

    // ---- a test node
    await detach()
    await attach(anvil.url)
    await until(async () => /Attached, test node/.test(await pill.innerText()), 'the mark of a test node')
    assert.equal(await pill.locator('.badge').count(), 0)
    assert.equal((await state()).labels[alice.toLowerCase()].name, 'Alice')
    const count = async () => Number(await rpc('rpc.call', { method: 'eth_getTransactionCount', params: [alice, 'latest'] }))
    const send = async () => { await open('interact'); await interact.getByRole('button', { name: 'Deploy Logic' }).click() }
    let before = await count()
    await send()
    await dialog.getByLabel('Do not ask again while attached to this node').check()
    await shot('attached-test-node')
    await yes()
    await until(async () => (await count()) === before + 1, 'the confirmed send')
    await send()
    await until(async () => (await count()) === before + 2, 'the send that was not asked about')
    await nothingWaits()
    await detach()
    await attach(anvil.url)
    await send()
    await dialog.waitFor()
    await no()
    assert.equal(await count(), before + 2)
    step('a test node can be allowed, until it is left')

    // ---- the app's own node
    await detach()
    await page.getByRole('button', { name: 'Start Anvil' }).first().click()
    await until(async () => (await state()).node.managed && (await state()).accounts.length, 'our own node')
    before = await count()
    await send()
    await until(async () => (await count()) === before + 1, 'a send without a question')
    await nothingWaits()
    step("the app's own node is never asked about")
  } finally {
    geth.close()
    anvil.proc.kill()
  }
})
