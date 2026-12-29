import { describe, expect, it } from 'vitest'
import lab from '../lab/artifacts.json'
import type { Contract } from '../types'
import { fileName, fromFile, move, size, toFile } from './notebook-model'

describe('notebook model', () => {
  const token = { name: 'X', source: 'src/X.sol', build: 'b', ...(Object.values(lab.contracts)[0] as object) } as unknown as Contract
  const own = (token as unknown as { sourceId: string }).sourceId

  it('keeps only the sources the source map points at', () => {
    const builds = { b: { files: { [own]: 'src/X.sol', '999': 'lib/Unused.sol' }, edits: { '999': [] } } }
    const f = toFile({ ...token, source: 'src/X.sol' }, builds)
    expect(f.files).toEqual({ [own]: 'src/X.sol' })
    expect(f.edits).toEqual({})
  })

  it('gives an imported contract its own sources, and can export it again', () => {
    const builds = { b: { files: { [own]: 'src/X.sol' }, edits: {} } }
    const written = toFile(token, builds)
    const [back] = fromFile([written], { 'src/X.sol': 'contract X {}', 'src/Other.sol': '' })
    expect(back.embedded).toEqual({ files: { [own]: 'src/X.sol' }, edits: {}, text: { 'src/X.sol': 'contract X {}' } })
    expect(back.deployedBytecode).toBe(token.deployedBytecode)
    expect(toFile(back, {}).text).toEqual({ 'src/X.sol': 'contract X {}' })
    expect(toFile(back, {}).files).toEqual(written.files)
  })

  it('does not take prototype names for sources', () => {
    const [c] = fromFile([{ ...toFile(token, {}), files: { '0': 'constructor' } }], {})
    expect(c.embedded?.text).toEqual({})
  })

  it('reorders, names and sizes', () => {
    expect(move([1, 2, 3], 0, 1)).toEqual([2, 1, 3])
    expect(move([1, 2, 3], 0, -1)).toEqual([1, 2, 3])
    expect(move([1, 2, 3], 2, 1)).toEqual([1, 2, 3])
    expect(fileName('Re-entrancy: step 1!')).toBe('re-entrancy-step-1.experiment.json.gz')
    expect(fileName('  ')).toBe('experiment.experiment.json.gz')
    expect([size(512), size(2048), size(3 << 20)]).toEqual(['512 B', '2 kB', '3.0 MB'])
  })
})
