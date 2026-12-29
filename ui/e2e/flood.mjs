// However much is printed, the page goes on answering.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { assert, sleep, step, until, withStudio } from './harness.mjs'

/** Lint complains about every one of these lines, several times. */
const noisy = (i) => `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract M${i} {
${Array.from({ length: 25 }, (_, k) => `    uint256 public Bad_name${k}; function Do_it${k}(uint256 a) external { Bad_name${k} = a / 3 * 2; }`).join('\n')}
}
`

await withStudio(async ({ page, project, inPage, open, node, shot }) => {
  const root = await project('starter')
  mkdirSync(`${root}/src/noisy`)
  for (let i = 0; i < 100; i++) writeFileSync(`${root}/src/noisy/M${i}.sol`, noisy(i))
  const p = await open('problems')
  const front = (tab) => p.getByRole('tab', { name: tab, exact: true }).click()
  const text = () => p.locator('.prb-stream').innerText()
  /** The longest time in which the page did nothing else while `f` ran. */
  const silence = async (f, arg) => {
    await inPage(() => {
      const g = (window.__gap = { last: performance.now(), max: 0 })
      g.timer = setInterval(() => { const now = performance.now(); g.max = Math.max(g.max, now - g.last); g.last = now }, 20)
    })
    const result = await inPage(f, arg)
    await sleep(300)
    return { result, ms: await inPage(() => { clearInterval(window.__gap.timer); return Math.round(window.__gap.max) }) }
  }
  const LIMIT = 700 // on an idle machine it is under 100; without the pacing seconds, or minutes

  await front('Output')
  const built = await silence(() => window.studio.build(true))
  assert.equal(built.result, true)
  assert.ok(built.ms < LIMIT, `silent for ${built.ms} ms during a build`)
  assert.doesNotMatch(await text(), /mixed-case|divide-before-multiply/, 'a build is not linted for nobody')
  step(`a build with thousands of findings (${built.ms} ms)`)

  // The same findings, asked for: one line of JSON each.
  const lint = await silence(() => window.studio.call('tool.run', { tool: 'forge', args: ['lint', '--json'] }).then((r) => r.stdout.length + r.stderr.length))
  assert.ok(lint.result > 2_000_000, `${lint.result} characters`)
  assert.ok(lint.ms < LIMIT, `silent for ${lint.ms} ms while a command printed`)
  await until(async () => /^… [\d,]+ earlier lines not shown\n/.test(await text()), 'a note on what is left out')
  assert.match(await text(), /…? \([\d,]+ more characters\)|"level"/)
  assert.ok((await text()).length < 220_000)
  await shot('flood-output')
  step(`a command that prints megabytes (${lint.ms} ms)`)

  await node()
  await front('Node log')
  const log = await silence(async () => {
    const { rpc } = await import('/src/lib/chain.ts')
    for (let n = 0; n < 20; n++) await Promise.all(Array.from({ length: 200 }, () => rpc('eth_gasPrice')))
  })
  assert.ok(log.ms < LIMIT, `silent for ${log.ms} ms while the node logged`)
  await until(async () => ((await text()).match(/eth_gasPrice/g) ?? []).length > 1000, 'the log')
  step(`a busy node (${log.ms} ms)`)

  // Output still follows its end, until the reader scrolls up.
  await front('Output')
  const box = p.locator('.prb-stream')
  const atEnd = () => box.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 24)
  await until(atEnd, 'the end of the output')

  // Where warnings fail a build, lint is part of it.
  const toml = `${root}/foundry.toml`
  writeFileSync(toml, readFileSync(toml, 'utf8').replace('[profile.default]\n', '[profile.default]\ndeny = "warnings"\n'))
  assert.equal(await inPage(() => window.studio.build(true)), false)
  step('a project that forbids warnings is still linted')
})
