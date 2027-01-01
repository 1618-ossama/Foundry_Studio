// The notebook's pure logic: what goes into an experiment file and what comes out of one.
import { pcToRange, type Edit } from '../lib/evm'
import type { Contract } from '../types'
import type { Build } from '../lib/built'

export const SUFFIX = '.experiment.json.gz'
export interface Item { hash: `0x${string}`; note: string }

/** A contract as the file holds it: files by the compiler's source index. */
export interface FileContract {
  name: string
  source: string
  abi: Contract['abi']
  deployedBytecode: `0x${string}`
  sourceMap: string
  immutables: Contract['immutables']
  storageLayout: Contract['storageLayout']
  files: Record<string, string>
  edits: Record<string, Edit[]>
}

/** Only the sources its source map points at, and its own. */
export function toFile(c: Contract, builds: Record<string, Build>): FileContract & { text?: Record<string, string> } {
  const build = c.embedded ?? builds[c.build ?? '']
  const used = new Set([...pcToRange(c.deployedBytecode, c.sourceMap).values()].map((r) => String(r.file)))
  const files = Object.fromEntries(Object.entries(build?.files ?? {}).filter(([id, path]) => used.has(id) || path === c.source))
  const edits = Object.fromEntries(Object.keys(files).flatMap((id) => (build?.edits[id] ? [[id, build.edits[id]]] : [])))
  return {
    name: c.name, source: c.source, abi: c.abi, deployedBytecode: c.deployedBytecode, sourceMap: c.sourceMap ?? '',
    immutables: c.immutables ?? null, storageLayout: c.storageLayout ?? null, files, edits, text: c.embedded?.text,
  }
}

export function fromFile(all: FileContract[], sources: Record<string, string>): Contract[] {
  return all.map((c, i) => {
    const { files, edits, ...rest } = c
    const text = Object.fromEntries(Object.values(files).flatMap((p) => (Object.hasOwn(sources, p) ? [[p, sources[p]]] : [])))
    return { ...rest, build: `experiment:${i}`, bytecode: '0x', embedded: { files, edits, text } }
  })
}

export function move<T>(list: T[], from: number, by: -1 | 1): T[] {
  const to = from + by
  if (to < 0 || to >= list.length) return list
  const next = [...list]
  ;[next[from], next[to]] = [next[to], next[from]]
  return next
}

export const fileName = (title: string) => (title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'experiment') + SUFFIX

export const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1 << 20 ? `${Math.round(bytes / 1024)} kB` : `${(bytes / (1 << 20)).toFixed(1)} MB`)
