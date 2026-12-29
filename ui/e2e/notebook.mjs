// An experiment written in one Studio, exported to a file and opened in another.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { assert, flat, step, until, withStudio } from './harness.mjs'

const shared = mkdtempSync(join(tmpdir(), 'studio-notebook-'))
const file = join(shared, 'vault.experiment.json.gz')
const ETH = 10n ** 18n
const short = (h) => `${h.slice(0, 6)}…${h.slice(-4)}`
let h, vault

try {
  await withStudio(async ({ page, open, project, node, inPage, app, shot, rpc, dir }) => {
    await project('starter')
    await node({ chainId: 4242 })
    ;[h, vault] = await app(async (c, s) => {
      const [alice, bob] = s.get().accounts, E = 10n ** 18n
      const v = await c.deploy(s.get().contracts.find((x) => x.name === 'Vault'))
      const sent = [
        await c.write(v, 'deposit', [], alice, { value: 3n * E }),
        await c.write(v, 'deposit', [], bob, { value: 2n * E }),
        await c.write(v, 'withdraw', [E], alice),
        await c.write(v, 'withdraw', [5n * E], bob, { force: true }),
      ].map((r) => r.transactionHash)
      return [{ deploy: v.receipt.transactionHash, alice: sent[0], bob: sent[1], withdraw: sent[2], revert: sent[3] }, v.address]
    })

    // As if attached by hand: the file has to say that the name is the user's.
    await inPage((a) => window.studio.labelAddress(a, 'Vault', { name: 'Vault' }, true), vault)

    const nb = await open('notebook')
    await nb.getByLabel('Title').fill('Vault walk-through')
    await nb.getByLabel('Notes (Markdown)').fill('## What happens\n**Bob** asks for more than he has.\n<img src=x onerror="window.__pwned=1">\n[docs](javascript:window.__pwned=2)')
    for (const hash of [h.withdraw, h.alice, h.revert]) await nb.getByRole('button', { name: `Add ${short(hash)}` }).click()
    await nb.getByRole('button', { name: 'Move transaction 2 up' }).click()
    await nb.getByLabel('Note on transaction 1').fill('Alice puts in 3 ETH.')
    await nb.getByLabel('Note on transaction 3').fill('This one **reverts**.')
    await until(async () => /1 \| Alice → Vault deposit block 2.*2 \| Alice → Vault withdraw block 4.*3 \| Bob → Vault withdraw block 5/s.test(await flat(nb.locator('.nb-items'))), 'the list in the chosen order')
    await shot('notebook-write')

    await nb.getByRole('button', { name: 'Export…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Export experiment' })
    await dialog.getByLabel('Save as').fill(join(shared, 'wrong.json'))
    await dialog.getByRole('button', { name: 'Export', exact: true }).click()
    assert.match(await flat(dialog.getByRole('alert')), /ending in \.experiment\.json\.gz/)
    await dialog.getByLabel('Save as').fill(file)
    await shot('notebook-export')
    await dialog.getByRole('button', { name: 'Export', exact: true }).click()
    assert.match(await flat(dialog.getByTestId('exported')), /Saved \d+ kB to .*vault\.experiment\.json\.gz.*1 contract and 1 source file included/)
    await dialog.getByRole('button', { name: 'Done' }).click()
    step('transactions picked, ordered, annotated and exported')

    const text = gunzipSync(readFileSync(file)).toString()
    const root = await inPage(() => window.studio.get().project.root)
    for (const secret of [homedir(), dir, root, 'mnemonic', 'junk']) assert.ok(!text.includes(secret), `the export contains ${secret}`)
    // Anvil's first key, which unlocks the account that sent these.
    assert.ok(!text.includes('ac0974bec39a17e36ba4a6b4d238ff944bacb478'))
    const doc = JSON.parse(text)
    assert.deepEqual([doc.format, doc.version, doc.node.chainId, doc.history], ['foundry-studio-experiment', 1, 4242, 'listed'])
    assert.deepEqual(doc.transactions.map((t) => [t.hash, t.block]), [[h.alice, 2], [h.withdraw, 4], [h.revert, 5]])
    assert.deepEqual(Object.keys(doc.sources), ['src/Vault.sol'])
    // One state for the block before each of blocks 2, 4 and 5.
    assert.equal(doc.state.historical_states.length, 3)
    assert.ok(doc.labels.some((l) => l.address === vault.toLowerCase() && l.name === 'Vault' && l.kept === true))
    step('the file has what it should and nothing from this machine')
    assert.equal((await rpc('rpc.call', { method: 'eth_blockNumber' })), '0x5')

    // The Node panel's scenarios keep that history too.
    await inPage(async () => {
      const m = await import('/src/panels/node-state.ts')
      await m.loadScenario((await m.saveScenario('kept'))[0])
    })
    assert.equal((await rpc('rpc.call', { method: 'debug_traceTransaction', params: [h.revert, {}] })).failed, true)
    step('a saved scenario can still be debugged after loading')
  })

  // A second Studio: its own data directory, no project.
  await withStudio(async ({ page, rpc, open, inPage, shot }) => {
    const call = (method, ...params) => rpc('rpc.call', { method, params })
    const nb = await open('notebook')
    await nb.getByRole('button', { name: 'Import experiment…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Import experiment' })
    const read = async (path) => { await dialog.getByLabel('Experiment file').fill(path); await dialog.getByRole('button', { name: 'Read file' }).click() }

    const bad = join(shared, 'bad.experiment.json.gz')
    writeFileSync(bad, gzipSync(JSON.stringify({ ...JSON.parse(gunzipSync(readFileSync(file))), sources: { '../../escape.sol': 'x' } })))
    await read(bad)
    assert.match(await flat(dialog.getByRole('alert')), /source path is unsafe/)
    await read(join(shared, 'none.experiment.json.gz'))
    assert.match(await flat(dialog.getByRole('alert')), /does not exist/)

    await read(file)
    const summary = await flat(dialog.getByTestId('summary'))
    assert.match(summary, /Nothing has been loaded yet.*Vault walk-through.*ID 4242, block 5.*3 listed; only listed ones can be debugged.*Vault/s)
    assert.equal((await rpc('anvil.status')).running, false)
    await shot('notebook-summary')
    await dialog.getByRole('button', { name: 'Start node and load' }).click()
    await dialog.waitFor({ state: 'detached', timeout: 60_000 })
    step('the summary is shown before anything is loaded')
    await until(() => inPage((a) => window.studio.get().labels[a.toLowerCase()]?.kept, vault), 'a name the user set, still marked as theirs')

    await until(async () => (await nb.locator('article > h2').innerText()) === 'Vault walk-through', 'the notes')
    assert.equal(await nb.locator('article .md h2').innerText(), 'What happens')
    // Raw HTML from the file is shown as text, and its link goes nowhere.
    assert.match(await nb.locator('article .md').innerText(), /<img src=x onerror=/)
    assert.equal(await nb.locator('.md img, .md a').count(), 0)
    assert.equal(await page.evaluate(() => window.__pwned), undefined)
    await until(async () => /1 \| Alice → Vault deposit block 2.*Alice puts in 3 ETH\..*2 \| Alice → Vault withdraw block 4.*3 \| Bob → Vault withdraw block 5.*This one reverts\./s.test(await flat(nb.locator('.nb-items'))), 'decoded, named, ordered transactions')
    await shot('notebook-read')

    // 3 + 2 - 1 deposited, held by the vault.
    assert.equal(BigInt(await call('eth_getBalance', vault, 'latest')), 4n * ETH)
    assert.equal(await call('eth_chainId'), '0x1092')
    for (const hash of [h.alice, h.withdraw, h.revert]) {
      const trace = await call('debug_traceTransaction', hash, {})
      assert.equal(trace.failed, hash === h.revert)
      assert.ok(trace.structLogs.length > 20)
    }

    await nb.getByTestId('item').nth(2).getByRole('button', { name: 'Debug' }).click()
    const dbg = await open('debugger')
    await until(async () => /Vault · src\/Vault\.sol/.test(await dbg.locator('.dbg-source-head').innerText()), 'the source from the file')
    await until(async () => /InsufficientBalance/.test(await dbg.innerText()), 'the revert reason')
    await shot('notebook-debugger')
    await (await open('notebook')).getByTestId('item').nth(1).getByRole('button', { name: 'Inspect' }).click()
    const tx = await open('transaction')
    await until(async () => /Vault\.withdraw.*Alice.*Vault/s.test(await flat(tx.locator('.tx-head'))), 'the call by name')
    step('every listed transaction replays, with source, names and decoded errors')

    // The loaded node is an ordinary one: new transactions work and it can be passed on.
    await call('eth_sendTransaction', { from: (await inPage(() => window.studio.get().accounts))[0], to: vault, value: '0x1', data: '0xd0e30db0' })
    await until(async () => BigInt(await call('eth_getBalance', vault, 'latest')) === 4n * ETH + 1n, 'a new deposit')
    const again = join(shared, 'again.experiment.json.gz')
    await open('notebook')
    await nb.getByRole('button', { name: 'Export…' }).click()
    const exporting = page.getByRole('dialog', { name: 'Export experiment' })
    await exporting.getByLabel('Save as').fill(again)
    await exporting.getByRole('button', { name: 'Export', exact: true }).click()
    await exporting.getByTestId('exported').waitFor()
    assert.deepEqual(Object.keys(JSON.parse(gunzipSync(readFileSync(again))).sources), ['src/Vault.sol'])
    await exporting.getByRole('button', { name: 'Done' }).click()
    step('a loaded experiment can be continued and exported again, sources included')

    await page.setViewportSize({ width: 700, height: 900 })
    await open('notebook')
    await shot('notebook-narrow')
    await nb.getByRole('button', { name: 'Import…' }).click()
    await read(file)
    await dialog.getByRole('button', { name: 'Replace node and load' }).waitFor()
    await shot('notebook-summary-narrow')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
  })
} finally {
  rmSync(shared, { recursive: true, force: true })
}
