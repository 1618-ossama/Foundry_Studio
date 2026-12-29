// Compiles the sample contracts that labs and lessons use into ui/src/lab/*.json, so that those work
// offline without solc. Re-run after editing the src folder of one of these samples; with a name, such as
// `accounts`, only that file is written.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const FILES = { artifacts: ['defi-lab', 'security-lab', 'evm-lab'], ethereum: ['ethereum-lab'], accounts: ['accounts-lab'] }

function compile(samples) {
  const out = { solc: '0.8.30', contracts: {}, sources: {} }
  for (const sample of samples) {
    const dir = mkdtempSync(join(tmpdir(), 'lab-'))
    try {
      cpSync(join(root, 'samples', sample), dir, { recursive: true })
      rmSync(join(dir, 'test'), { recursive: true })
      // No metadata hash: keeps bytecode identical wherever this runs.
      execFileSync('forge', ['build', '--use', out.solc, '--no-metadata', '--ast', '--extra-output', 'storageLayout'], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] })
      for (const file of readdirSync(join(dir, 'out')).filter((f) => f.endsWith('.sol'))) {
        const source = `${sample}/src/${file}`
        out.sources[source] = readFileSync(join(dir, 'src', file), 'utf8')
        for (const a of readdirSync(join(dir, 'out', file))) {
          const j = JSON.parse(readFileSync(join(dir, 'out', file, a), 'utf8'))
          if (j.bytecode.object === '0x') continue
          out.contracts[a.replace('.json', '')] = {
            source,
            sourceId: String(j.id),
            abi: j.abi,
            bytecode: j.bytecode.object,
            deployedBytecode: j.deployedBytecode.object,
            sourceMap: j.deployedBytecode.sourceMap,
            creationSourceMap: j.bytecode.sourceMap,
            immutables: j.deployedBytecode.immutableReferences ?? {},
            storageLayout: j.storageLayout,
          }
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  return out
}

for (const [name, samples] of Object.entries(FILES)) {
  if (process.argv[2] ? process.argv[2] !== name : !samples.every((s) => existsSync(join(root, 'samples', s)))) continue
  const out = compile(samples)
  writeFileSync(join(root, `ui/src/lab/${name}.json`), JSON.stringify(out, null, 1) + '\n')
  console.log(`${name}: ${Object.keys(out.contracts).join(', ')}`)
}
