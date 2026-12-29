import { describe, expect, it, vi } from 'vitest'
import { editsByFile, fromUri, toUri, withoutImages } from './lsp'

// The transport looks for a window when it is loaded; nothing here calls it.
vi.mock('../backend', () => ({}))

const root = '/home/u/my project#1'

describe('paths and URIs', () => {
  it('round-trips names that need escaping', () => {
    expect(toUri(root, 'src/A b.sol')).toBe('file:///home/u/my%20project%231/src/A%20b.sol')
    expect(fromUri(root, toUri(root, 'src/é %.sol'))).toBe('src/é %.sol')
  })
  it('refuses anything outside the project', () => {
    for (const uri of [
      'file:///home/u/other/src/A.sol',
      'file:///home/u/my%20project%231-old/A.sol',
      'file:///home/u/my%20project%231/../x.sol',
      'file:///home/u/my%20project%231/src/%2E%2E/%2E%2E/x.sol',
      'file:///home/u/my%20project%231',
      'untitled:A.sol',
      'file:///%zz',
    ]) expect(fromUri('/home/u/my project#1', uri), uri).toBeNull()
  })
})

describe('rename edits', () => {
  const edit = { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: 'b' }
  const at = (path: string) => ({ textDocument: { uri: toUri(root, path) }, edits: [edit] })
  it('groups them by file, in either shape', () => {
    expect([...editsByFile(root, { documentChanges: [at('src/A.sol'), at('test/A.t.sol'), at('src/A.sol')] })!].map(([p, e]) => [p, e.length])).toEqual([['src/A.sol', 2], ['test/A.t.sol', 1]])
    expect(editsByFile(root, { changes: { [toUri(root, 'src/A.sol')]: [edit] } })!.size).toBe(1)
  })
  it('rejects the whole rename if one file is elsewhere or it is not a text edit', () => {
    expect(editsByFile(root, { documentChanges: [at('src/A.sol'), { textDocument: { uri: 'file:///etc/passwd' }, edits: [edit] }] })).toBeNull()
    expect(editsByFile(root, { documentChanges: [{}] })).toBeNull()
  })
})

it('keeps hover text from loading images', () => {
  expect(withoutImages('see ![pixel](https://example.org/p.png)')).toBe('see [pixel](https://example.org/p.png)')
})
