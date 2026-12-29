// State that has to end with the node or project it belongs to.
import { execFileSync } from 'node:child_process'
import { assert, step, until, withStudio } from './harness.mjs'

await withStudio(async ({ page, rpc, inPage, node, open, dir }) => {
  await node()
  await inPage(async () => (await import('/src/panels/notebook-state.ts')).useNotebook.setState({ forkBlock: 19_000_000 }))
  await node()
  assert.equal(await inPage(async () => (await import('/src/panels/notebook-state.ts')).useNotebook.getState().forkBlock), null)
  step('a new node is not taken for the fork an experiment was loaded into')

  const [a, b] = [await rpc('project.create', { sample: 'evm-lab', parent: dir, name: 'other' }), await rpc('project.create', { sample: 'starter', parent: dir, name: 'busy' })]
  await inPage(async (p) => { await window.studio.adoptProject(p); await window.studio.build() }, b)
  const tests = await open('tests')
  await tests.getByRole('tab', { name: 'Campaigns' }).click()
  await tests.getByLabel('Campaign test').selectOption({ label: /Solvent/ }).catch(() => {})
  await tests.getByLabel('Time limit (s)').fill('3600')
  await tests.getByRole('button', { name: 'Run campaign' }).click()
  // At once, so that there may not even be a job to cancel yet.
  await inPage((path) => window.studio.openProject(path), a.root)
  await until(() => inPage(async () => !(await import('/src/panels/tests-state.ts')).useTests.getState().campaigning), 'the campaign of the other project to end')
  assert.equal(await inPage(() => window.studio.get().jobs.filter((j) => j.code === undefined).length), 0)
  await tests.getByRole('button', { name: 'Run tests' }).click()
  await tests.locator('.tests-row').first().waitFor({ timeout: 60_000 })
  step('a campaign ends with its project, and the next one can be tested')

  // The same with Stop, pressed before forge has started.
  await inPage((path) => window.studio.openProject(path), b.root)
  await tests.getByRole('tab', { name: 'Campaigns' }).click()
  await tests.getByLabel('Time limit (s)').fill('3600')
  await tests.getByRole('button', { name: 'Run campaign' }).click()
  await tests.getByRole('button', { name: 'Stop', exact: true }).click()
  await tests.getByRole('button', { name: 'Run campaign' }).waitFor()
  assert.equal(await page.locator('.error-box').count(), 0, 'stopping is not an error')
  step('Stop works before there is anything to stop')
})

// Nodes have no business going on when the app is killed.
await withStudio(async ({ rpc, crash }) => {
  await rpc('anvil.start', { chainId: 778899 })
  await rpc('networks.start', { chainId: 778900 })
  const nodes = () => execFileSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8' }).split('\n').filter((l) => /anvil .*--chain-id=(778899|778900)( |$)/.test(l))
  assert.equal(nodes().length, 2)
  await crash()
  try {
    await until(() => !nodes().length, 'the nodes to end')
  } finally {
    // Not left behind by a failing test either.
    for (const l of nodes()) process.kill(Number.parseInt(l, 10))
  }
  step('nodes end with the app, also when it is killed')
})
