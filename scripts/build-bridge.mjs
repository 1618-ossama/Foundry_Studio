// Compiles the bridge contracts the Networks panel deploys into ui/src/lab/bridge.json.
// Re-run after editing samples/bridge-lab/src.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const out = {}
const dir = mkdtempSync(join(tmpdir(), 'lab-'))
try {
  cpSync(join(root, 'samples/bridge-lab'), dir, { recursive: true })
  rmSync(join(dir, 'test'), { recursive: true })
  execFileSync('forge', ['build', '--use', '0.8.30', '--no-metadata'], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] })
  for (const [file, name] of [['Token', 'Token'], ['Bridge', 'BridgeVault'], ['Bridge', 'BridgeMinter']]) {
    const j = JSON.parse(readFileSync(join(dir, 'out', `${file}.sol`, `${name}.json`), 'utf8'))
    out[name] = { abi: j.abi, bytecode: j.bytecode.object }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
writeFileSync(join(root, 'ui/src/lab/bridge.json'), JSON.stringify(out) + '\n')
console.log(Object.keys(out).join(', '))
