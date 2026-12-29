// Opens every panel with a live project and node, and drives the main journeys once.
import { withStudio } from './harness.mjs'

const ok = (c, m) => { if (!c) throw new Error(m) }
await withStudio(async ({ page, rpc, open, project, inPage }) => {
  await project('starter')
  await rpc('anvil.start', {})
  const hash = await inPage(async () => {
    const s = window.studio
    while (!s.get().accounts.length) await new Promise((r) => setTimeout(r, 50))
    const vault = s.get().contracts.find((c) => c.name === 'Vault')
    const [from] = s.get().accounts
    const rpc = (method, params) => s.call('rpc.call', { method, params })
    const mined = async (tx) => rpc('eth_getTransactionReceipt', [await rpc('eth_sendTransaction', [tx])])
    const { contractAddress: to } = await mined({ from, data: vault.bytecode })
    s.labelAddress(to, 'Vault', vault)
    const { transactionHash } = await mined({ from, to, data: '0xd0e30db0', value: '0xde0b6b3a7640000' }) // deposit()
    s.openTx(transactionHash)
    return transactionHash
  })
  ok(/^0x[0-9a-f]{64}$/.test(hash), 'no transaction hash')
  const ids = await inPage(() => Object.keys(window.studio.HOME))
  for (const id of ids) {
    const panel = await open(id)
    await panel.locator('.empty strong', { hasText: 'Loading' }).waitFor({ state: 'detached' })
    ok(!(await panel.getByText('This panel crashed').count()), `${id} crashed`)
    ok((await panel.innerText()).trim() || ['terminal', 'chisel'].includes(id), `${id} rendered nothing`)
  }
  // A project whose contracts share names with the built-in labs.
  await project('defi-lab')
  for (const id of ['interact', 'storage', 'opcodes', 'architecture', 'debugger']) await open(id)
  await (await open('home')).click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+k')
  await page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox').fill('gas')
  await page.keyboard.press('Enter')
  ok(await page.locator('[data-panel="gas"]').isVisible(), 'palette did not open Gas')
  console.log(`ok: ${ids.length} panels, command palette, deploy and call`)
})
