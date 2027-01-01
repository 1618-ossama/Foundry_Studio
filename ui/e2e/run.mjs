// Runs the browser suites. Each uses its own ports, data directory and project, so they can overlap;
// how many do depends on the machine. `node e2e/run.mjs observe learn` runs only those, and `observe@amsterdam`
// runs one with nodes that have the rules of that upgrade.
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { withStudio } from './harness.mjs'

// Longest first, so the last ones to finish are short.
const ALL = ['campaigns', 'flood', 'proxies', 'notebook', 'defi', 'editor-lsp', 'editor-keys', 'desktop-qa', 'learn', 'testing', 'observe', 'develop', 'regressions', 'simulate', 'contracts', 'smoke', 'security', 'debugtest', 'analysis', 'compare', 'networks', 'plugins', 'fuzzers', 'analysers', 'release', 'hostile', 'lifecycle', 'panels', 'docks', 'audit', 'versions', 'challenges', 'bitcoin', 'btc-locks', 'learn-bitcoin', 'learn-ethereum', 'learn-accounts', 'challenges-bitcoin', 'trust', 'attached', 'honest', 'variables', 'keyboard', 'size', 'upgrade',
  // What goes by prices, on a chain with those of the newest upgrade.
  ...['regressions', 'observe', 'learn-ethereum', 'contracts', 'defi', 'learn', 'learn-accounts'].map((name) => `${name}@amsterdam`)]
const wanted = process.argv.slice(2)
// PART=2/4 is the second quarter. Every fourth, as the list is in order of length.
const [part, parts] = (process.env.PART ?? '1/1').split('/').map(Number)
const queue = wanted.length ? wanted : ALL.filter((_, i) => i % parts === part - 1)
// All suites share Vite's cache of libraries. If it is missing or old, several servers would rebuild it
// under each other's feet, and pages would ask for files that are gone. So the app is opened once before.
await withStudio(async () => {})
const width = Math.max(1, Math.min(6, Math.floor(availableParallelism() / 4)))
let failed = 0

const run = (name) => new Promise((done) => {
  const started = Date.now()
  let output = ''
  const [suite, hardfork] = name.split('@')
  const p = spawn(process.execPath, [join(import.meta.dirname, `${suite}.mjs`)], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...(hardfork && { HARDFORK: hardfork }) } })
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (output += d))
  p.on('exit', (code) => {
    if (code) failed++
    console.log(`${code ? 'FAIL' : 'ok  '} ${name} (${Math.round((Date.now() - started) / 1000)} s)${code ? `\n${output}` : ''}`)
    done()
  })
})
await Promise.all(Array.from({ length: width }, async () => { while (queue.length) await run(queue.shift()) }))
process.exit(failed ? 1 : 0)
