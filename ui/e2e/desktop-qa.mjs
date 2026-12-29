// The Update Foundry button, against a stand-in foundryup in a Foundry folder of its own (success,
// failure, long output, cancelling, what has to be stopped first), and forking from endpoints that
// misbehave. The real foundryup is never reachable: HOME, FOUNDRY_DIR and PATH are all replaced.
// STUDIO_PUBLIC_RPC=<url of a mainnet node> adds a few read-only requests to a public network.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { assert, flat, serve, step, until, withStudio } from './harness.mjs'

const home = mkdtempSync(join(tmpdir(), 'studio-foundryup-'))
const bin = join(home, '.foundry/bin'), mode = join(home, 'mode'), pid = join(home, 'pid')
// Links to the four tools only: the folder they are installed in may hold a foundryup too.
const tools = join(home, 'tools')
mkdirSync(tools)
for (const t of ['forge', 'cast', 'anvil', 'chisel']) symlinkSync(realpathSync(execFileSync('which', [t], { encoding: 'utf8' }).trim()), join(tools, t))
mkdirSync(bin, { recursive: true })
// Compilers already downloaded, so that the suite does not fetch them again.
for (const svm of ['.svm', '.local/share/svm']) if (existsSync(join(homedir(), svm))) cpSync(join(homedir(), svm), join(home, svm), { recursive: true })
const env = { HOME: home, FOUNDRY_DIR: join(home, '.foundry'), PATH: `${tools}:/usr/bin:/bin` }
writeFileSync(join(bin, 'foundryup'), `#!/bin/sh
echo $$ > "${pid}"
printf '.xOx.xOx.xOx\\n Portable and modular toolkit\\n.xOx.xOx.xOx\\n' >&2
case $(cat "${mode}") in
  ok)
    echo 'foundryup: installing foundry (version stable)'
    printf '#!/bin/sh\\necho "forge Version: 9.9.9-standin"\\n' > "${bin}/forge"
    chmod +x "${bin}/forge"
    echo 'foundryup: done!' ;;
  fail)
    printf 'Error: \\n   0: failed to fetch release tags\\n   1: error sending request for url (https://example.invalid)\\n   2: dns error\\n\\nLocation:\\n   src/download.rs:101\\n' >&2
    exit 1 ;;
  long)
    seq -f 'downloading part %g' 20000
    sleep 60 ;;
esac
`, { mode: 0o755 })

const running = () => existsSync(pid) && spawnSync('kill', ['-0', readFileSync(pid, 'utf8').trim()]).status === 0

try {
  await withStudio(update, { env })
  rmSync(join(bin, 'forge')) // the stand-in's "new version"
  await withStudio(forking, { env })
  if (process.env.STUDIO_PUBLIC_RPC) await withStudio((t) => publicFork(t, process.env.STUDIO_PUBLIC_RPC), { env })
  else console.log('skip  forking a public network: set STUDIO_PUBLIC_RPC to run it')
} finally {
  rmSync(home, { recursive: true, force: true })
}

async function update({ page, rpc, open, node, shot }) {
    const panel = await open('settings')
    const update = panel.getByRole('button', { name: 'Update Foundry' })
    const forge = panel.locator('.set-tools li').first()
    assert.doesNotMatch(await flat(forge), /9\.9\.9/)

    // ---- what has to be stopped first
    await node()
    writeFileSync(mode, 'ok')
    await update.click()
    await panel.getByRole('alert').getByText('Stop the local node first').waitFor()
    assert.ok(!existsSync(pid), 'foundryup must not have been started')
    await rpc('anvil.stop')
    step('refused while the local node runs')

    // ---- failure
    writeFileSync(mode, 'fail')
    await update.click()
    const alert = panel.getByRole('alert')
    await alert.getByText('foundryup failed (exit 1): failed to fetch release tags: dns error. Check the network connection and try again.').waitFor()
    assert.doesNotMatch(await alert.locator('pre').innerText(), /xOx/)
    await shot('update-failed')
    step('failure says why')

    // ---- long output, then cancel
    writeFileSync(mode, 'long')
    await update.click()
    await panel.getByText('downloading part 20000').waitFor()
    assert.equal(await update.isDisabled(), true)
    assert.equal(await alert.count(), 0, 'the old failure is cleared')
    assert.equal((await panel.locator('.set-output').innerText()).split('\n').length, 6)
    await shot('update-running')
    await page.setViewportSize({ width: 700, height: 920 })
    await shot('update-running-700')
    await page.setViewportSize({ width: 1480, height: 920 })
    // Closing and reopening the panel keeps the run on screen.
    await page.evaluate(() => window.studio.openPanel('home'))
    await open('settings')
    await panel.getByText('downloading part 20000').waitFor()
    await assert.rejects(rpc('toolchain.update'), /Wait for the running Foundry command/)
    await panel.getByRole('button', { name: 'Cancel update' }).click()
    await page.getByText('Update cancelled').waitFor()
    await until(() => !running(), 'foundryup to be stopped')
    await until(() => update.isEnabled(), 'the button')
    assert.equal(await panel.getByRole('button', { name: 'Cancel update' }).count(), 0)
    step('long output is followed, and can be cancelled')

    // ---- success
    writeFileSync(mode, 'ok')
    await update.click()
    await page.getByText('foundryup finished').waitFor()
    await until(async () => /forge \| 9\.9\.9-standin \| foundryup/.test(await flat(forge)), 'the new version')
    await shot('update-done')
    step('success refreshes the versions')
}

/** An endpoint in front of `upstream` that fails in the way its path says. */
async function endpoint(upstream) {
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const reply = (status, text, type = 'application/json') => res.writeHead(status, { 'content-type': type }).end(text)
    if (req.url === '/limited') return reply(429, '{"jsonrpc":"2.0","id":1,"error":{"code":429,"message":"Too many requests"}}')
    if (req.url === '/page') return reply(200, '<!doctype html><title>Block explorer</title>', 'text/html')
    // Like a node that is not an archive: it knows the chain and the blocks, but no state.
    const call = JSON.parse(body)
    const state = ['eth_getBalance', 'eth_getCode', 'eth_getStorageAt', 'eth_getTransactionCount', 'eth_getProof', 'eth_getAccountInfo']
    const answer = async (c) => state.includes(c.method)
      ? { jsonrpc: '2.0', id: c.id, error: { code: -32000, message: 'state not available: historical state 0x1234' } }
      : (await fetch(upstream, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(c) })).json()
    reply(200, JSON.stringify(Array.isArray(call) ? await Promise.all(call.map(answer)) : await answer(call)))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }
}

async function forking({ page, rpc, open, project, shot }) {
  await project('starter')
  const { proc: origin, url: upstream } = await serve((port) => spawn(join(tools, 'anvil'), ['--port', String(port), '--silent'], { env: { ...process.env, ...env } }))
  const stub = await endpoint(upstream)
  try {
    const node = await open('node')
    const failsWith = async (url, message, block = '') => {
      await node.getByLabel('Fork from RPC URL').fill(url)
      await node.getByLabel('Fork at block').fill(block)
      await node.getByRole('button', { name: 'Start', exact: true }).click()
      await node.getByRole('alert').getByText(`Anvil could not fork: ${message}`).waitFor()
      assert.equal((await rpc('anvil.status')).running, false)
    }
    // Port 1 is privileged, so nothing of an ordinary user listens there. `.invalid` never resolves.
    await failsWith('http://127.0.0.1:1', 'nothing is listening at the fork URL')
    await failsWith('http://no-such-host.invalid', 'the host name in the fork URL was not found')
    await failsWith(`${stub.url}/page`, 'the fork URL did not answer like an Ethereum RPC endpoint')
    await failsWith(`${stub.url}/limited`, 'the endpoint is limiting the rate of requests')
    await failsWith(upstream, 'the endpoint has no block with that number', '999')
    await failsWith(`${stub.url}/pruned`, 'the endpoint does not keep the state of that block', '0')
    await shot('fork-failed')
    await page.setViewportSize({ width: 700, height: 920 })
    await shot('fork-failed-700')
    await page.setViewportSize({ width: 1480, height: 920 })
    step('the node says why it could not fork')

    const tests = await open('tests')
    await tests.getByRole('button', { name: /Conditions/ }).click()
    await tests.getByLabel('Fork URL').fill('http://127.0.0.1:1')
    await tests.getByRole('button', { name: 'Run tests' }).click()
    await tests.getByText('Forge could not fork: nothing is listening at the fork URL').waitFor()
    await shot('fork-tests-failed')
    step('a test run says why it could not fork')
  } finally {
    stub.close()
    origin.kill()
  }
}

/** WETH at a recent block, read through the app's fork and directly with cast. */
async function publicFork({ rpc, open, project, inPage, app, shot }, url) {
  const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'
  const cast = (...args) => execFileSync(join(tools, 'cast'), [...args, '--rpc-url', url], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 60_000 }).trim()
  await project('starter')
  // Recent enough for a node that is not an archive, and old enough that all its backends have it.
  const block = Number(cast('block-number')) - 8
  await rpc('anvil.start', { forkUrl: url, forkBlock: block })
  await inPage(() => new Promise((r) => { const t = setInterval(() => window.studio.get().accounts.length && (clearInterval(t), r()), 100) }))
  const call = (data) => rpc('rpc.call', { method: 'eth_call', params: [{ to: WETH, data }, 'latest'] })
  // name() and totalSupply()
  for (const [data, signature] of [['0x06fdde03', 'name()'], ['0x18160ddd', 'totalSupply()']]) assert.equal(await call(data), cast('call', WETH, signature, '--block', String(block)))
  step(`fork at block ${block}: WETH reads match cast`)

  // deposit() 1 ETH, then step through it.
  const hash = await app(async (c, s, weth) => {
    const [from] = s.get().accounts
    const receipt = await c.send({ from, to: weth, data: '0xd0e30db0', value: '0xde0b6b3a7640000' })
    s.debug({ kind: 'tx', hash: receipt.transactionHash })
    return receipt.transactionHash
  }, WETH)
  const panel = await open('debugger')
  await panel.locator('.dbg-summary').waitFor({ timeout: 90_000 })
  assert.match(await flat(panel.locator('.dbg-summary')), /Succeeded/)
  const trace = await rpc('rpc.call', { method: 'debug_traceTransaction', params: [hash, {}] })
  assert.ok(trace.structLogs.some((l) => l.op === 'SSTORE') && trace.structLogs.some((l) => l.op === 'LOG2'))
  await shot('fork-debug')
  await rpc('anvil.stop')
  step('a transaction on the fork can be debugged')

  const tests = await open('tests')
  await tests.getByRole('button', { name: /Conditions/ }).click()
  await tests.getByLabel('Fork URL').fill(url)
  await tests.getByLabel('Fork block').fill(String(block))
  await tests.getByLabel('Contract filter (regex)').fill('ForkTest')
  await tests.getByRole('button', { name: 'Run tests' }).click()
  await until(async () => /Passed \| 1 \| Failed \| 0 \| Skipped \| 0/.test(await flat(tests.locator('.stats').first())), 'the fork test', 120_000)
  step('the fork test passes against the public network')
}
