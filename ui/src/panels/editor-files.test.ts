import { describe, expect, it } from 'vitest'
import { filesOf, findFiles } from './editor-files'

const files = ['.env', 'foundry.toml', 'lib/forge-std/src/Vault.sol', 'script/DeployVault.s.sol', 'src/Vault.sol', 'src/tokens/Token.sol', 'test/Vault.t.sol']

describe('finding a file', () => {
  it('lists the files of a tree, not its folders', () => {
    expect(filesOf([{ name: 'src', path: 'src', children: [{ name: 'A.sol', path: 'src/A.sol' }] }, { name: 'empty', path: 'empty', children: [] }, { name: '.env', path: '.env' }])).toEqual(['src/A.sol', '.env'])
  })

  it('puts the best match first and dependencies last', () => {
    expect(findFiles(files, 'vault', [])).toEqual(['src/Vault.sol', 'test/Vault.t.sol', 'script/DeployVault.s.sol', 'lib/forge-std/src/Vault.sol'])
  })

  it('takes several parts of a path, in any case', () => {
    expect(findFiles(files, 'TEST vault', [])).toEqual(['test/Vault.t.sol'])
    expect(findFiles(files, 'tok/tok', [])).toEqual(['src/tokens/Token.sol'])
    expect(findFiles(files, 'dplv', [])).toEqual(['script/DeployVault.s.sol'])
    expect(findFiles(files, '.env', [])).toEqual(['.env'])
    expect(findFiles(files, 'nothing', [])).toEqual([])
  })

  it('lists the files opened lately first while nothing is typed', () => {
    expect(findFiles(files, '', ['test/Vault.t.sol', 'gone.sol', 'foundry.toml']))
      .toEqual(['test/Vault.t.sol', 'foundry.toml', '.env', 'script/DeployVault.s.sol', 'src/tokens/Token.sol', 'src/Vault.sol', 'lib/forge-std/src/Vault.sol'])
    expect(findFiles(files, '', [], 2)).toHaveLength(2)
  })
})
