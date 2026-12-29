// Each step reproduces a bug that once got past review, because no screenshot could show it.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { withStudio } from './harness.mjs'

const done = (name) => console.log('ok  ', name)
await withStudio(async ({ page, rpc, open, project, inPage }) => {
  const root = await project('defi-lab')
  await rpc('anvil.start', {})
  await inPage(async () => { while (!window.studio.get().accounts.length) await new Promise((r) => setTimeout(r, 50)) })
  const editor = async (file) => {
    await inPage((f) => window.studio.openFile(f, 1), file)
    const p = await open('editor')
    await p.locator('.edt-tab.on', { hasText: file.split('/').pop() }).waitFor()
    await p.locator('.view-lines').click()
    await page.keyboard.press('Control+Home')
    return p
  }
  const unsaved = () => inPage(() => window.studio.get().unsaved)

  // --- unsaved edits
  let ed = await editor('src/Amm.sol')
  await page.keyboard.type('// draft\n')
  assert.deepEqual(await unsaved(), ['src/Amm.sol'])
  const home = await open('home')
  await home.getByRole('button', { name: 'Close project' }).click()
  const dialog = page.getByRole('dialog', { name: 'Unsaved changes' })
  await dialog.getByText('src/Amm.sol').waitFor()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  assert.ok(await inPage(() => window.studio.get().project), 'Cancel must keep the project open')
  assert.ok(!readFileSync(`${root}/src/Amm.sol`, 'utf8').startsWith('// draft'))
  await home.getByRole('button', { name: 'Close project' }).click()
  await dialog.getByRole('button', { name: 'Save all' }).click()
  await home.getByText('New from a sample').waitFor()
  assert.ok(readFileSync(`${root}/src/Amm.sol`, 'utf8').startsWith('// draft'), 'Save all must write the file')
  done('leaving a project asks about unsaved edits')

  // --- squiggles in files forge rewrites before compiling
  await inPage(async (path) => { await window.studio.openProject(path) }, root)
  const test = `${root}/test/Defi.t.sol`
  const src = readFileSync(test, 'utf8')
  const cut = src.lastIndexOf('}')
  writeFileSync(test, `${src.slice(0, cut)}    function broken() public { uint256 bad = "x"; }\n}\n`)
  const line = src.slice(0, cut).split('\n').length
  await inPage(() => window.studio.build())
  const problems = await open('problems')
  await problems.locator('.prb-list button', { hasText: 'not implicitly convertible' }).click()
  assert.match(await problems.locator('.prb-at').first().innerText(), new RegExp(`^${line}:`))
  ed = await open('editor')
  await ed.locator('.squiggly-error').first().waitFor()
  // The editor may still be scrolling to the line.
  const aligned = async () => {
    const mark = await ed.locator('.squiggly-error').first().boundingBox()
    const row = await ed.locator('.view-line', { hasText: 'uint256 bad' }).first().boundingBox()
    return !!mark && !!row && Math.abs(mark.y + mark.height - (row.y + row.height)) < 8
  }
  for (let i = 0; !(await aligned()); i++) {
    assert.ok(i < 50, 'the squiggle belongs on the offending line')
    await page.waitForTimeout(100)
  }
  writeFileSync(test, src)
  done('errors in tests point at the right line')

  // --- `=>` is not an unmatched bracket
  await editor('src/Token.sol')
  await ed.locator('.view-line', { hasText: 'mapping(address account =>' }).first().waitFor()
  assert.equal(await ed.locator('.unexpected-closing-bracket').count(), 0)
  done('arrows are not flagged as brackets')

  // --- source lines after an incremental build
  writeFileSync(`${root}/src/AAA.sol`, 'contract AAA { uint256 public v; }')
  writeFileSync(`${root}/src/Lending.sol`, `${readFileSync(`${root}/src/Lending.sol`, 'utf8')}\n// edited\n`)
  assert.ok(await inPage(() => window.studio.build()))
  await inPage(async () => {
    const c = await import('/src/lib/chain.ts'), s = window.studio
    const token = s.get().contracts.find((x) => x.name === 'Token')
    const t = await c.deploy(token, ['T', 'T'])
    s.debug({ kind: 'tx', hash: (await c.write(t, 'mint', [s.get().accounts[1], 5n])).transactionHash })
  })
  const dbg = await open('debugger')
  await dbg.locator('.dbg-explain').waitFor()
  await dbg.getByRole('tab', { name: 'Opcodes', exact: true }).click()
  await dbg.getByRole('button', { name: 'Next match' }).click()
  await dbg.locator('.dbg-source-head', { hasText: 'src/Token.sol' }).waitFor()
  assert.match(await dbg.locator('.code-line.active').innerText(), /totalSupply \+= value|balanceOf\[to\] \+= value/)
  done('source lines are right after an incremental build')

  // --- traces that would be hundreds of megabytes with memory
  const start = Date.now()
  await inPage(async () => {
    const c = await import('/src/lib/chain.ts'), s = window.studio
    const d = await c.deploy(s.labContract('SumNaive'))
    s.debug({ kind: 'tx', hash: (await c.write(d, 'add', [Array.from({ length: 400 }, (_, i) => BigInt(i))])).transactionHash })
  })
  await dbg.getByText('Too large to record memory').waitFor({ timeout: 20_000 })
  assert.ok(Date.now() - start < 15_000, `took ${Date.now() - start} ms`)
  await dbg.locator('.code-line.active').waitFor()
  await inPage(() => window.studio.debug({ kind: 'code', asm: 'loop: @loop JUMP' }))
  await dbg.getByText('out of gas').first().waitFor({ timeout: 20_000 })
  assert.match(await dbg.locator('.dbg-summary').innerText(), /1,000,000 gas/)
  done('huge traces and runaway loops stay usable')

  // --- addresses of a test trace are not on the live chain
  const labels = () => inPage(() => Object.keys(window.studio.get().labels).sort())
  const before = await labels()
  const tests = await open('tests')
  await tests.getByLabel('Test name filter (regex)').fill('test_LiquidationAfterPriceDrop')
  await tests.getByRole('button', { name: 'Run tests' }).click()
  const trace = tests.locator('.tests-trace')
  await trace.getByText('Lending').first().waitFor({ timeout: 40_000 })
  await trace.getByText(/vm\.\s*prank/).first().waitFor()
  assert.deepEqual(await labels(), before)
  done('test traces name their addresses, and only theirs')

  // --- a project contract sharing a name with a built-in one
  await inPage(async () => {
    const c = await import('/src/lib/chain.ts'), s = window.studio
    await c.deploy(s.labContract('Token'), ['Lab', 'LAB'], undefined, { label: 'lab token' })
  })
  assert.deepEqual(await inPage(async () => {
    const c = await import('/src/lib/chain.ts'), s = window.studio
    const of = async (name) => { const [a] = Object.entries(s.get().labels).find(([, l]) => l.name === name); return !!(await c.identify(a)).lab }
    return [await of('lab token'), await of('Token')]
  }), [true, false])
  done('lab and project versions of a contract are told apart')

  // --- stopping the node is final, even with the playground open
  await inPage(() => window.studio.debug({ kind: 'code', asm: 'PUSH 1 POP STOP' }))
  await dbg.getByText('Succeeded').waitFor()
  await rpc('anvil.stop')
  await page.waitForTimeout(1500)
  assert.equal((await rpc('anvil.status')).running, false, 'a panel restarted the node by itself')
  done('a stopped node stays stopped')

  // --- after a restart the same address can hold something else
  await rpc('anvil.start', {})
  assert.deepEqual(await inPage(async () => {
    const c = await import('/src/lib/chain.ts'), s = window.studio
    while (!s.get().accounts.length || !s.get().node.running) await new Promise((r) => setTimeout(r, 50))
    const id = await c.snapshot()
    const names = []
    for (const name of ['Logic', 'Layout']) {
      // Deployed behind the app's back, as a script in a terminal would.
      const hash = await c.rpc('eth_sendTransaction', { from: s.get().accounts[0], data: s.labContract(name).bytecode })
      const { contractAddress } = await c.receiptOf(hash)
      names.push((await c.identify(contractAddress)).name, contractAddress)
      if (name === 'Logic') await c.revertTo(id)
    }
    return [names[0], names[2], names[1] === names[3]]
  }), ['Logic', 'Layout', true])
  done('contracts are recognised by code, not by address')

  // --- terminals get their editing keys
  const term = await open('terminal')
  await term.locator('.xterm').click()
  await page.waitForTimeout(1500)
  await page.keyboard.type('echo kept-$((40+2)) dropped')
  for (let i = 0; i < ' dropped'.length; i++) await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Control+k')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1200)
  const screen = await term.locator('.xterm-rows').innerText()
  assert.match(screen, /kept-42(?! dropped)/)
  assert.doesNotMatch(screen, /kept-42 dropped/)
  assert.equal(await page.locator('.palette').count(), 0)
  done('Ctrl+K reaches the shell')

  // --- private keys stay out of the log
  const cast = await open('cast')
  await cast.getByLabel('Search commands').fill('wallet address')
  await cast.getByLabel('Search commands').press('Enter')
  const key = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
  await cast.getByLabel('Private key (test keys only)').fill(key)
  await cast.getByRole('button', { name: 'Run', exact: true }).click()
  await cast.getByText('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266').waitFor()
  assert.ok(!(await inPage(() => JSON.stringify(window.studio.get().jobs))).includes(key.slice(2)))
  done('private keys never reach the output log')
})
