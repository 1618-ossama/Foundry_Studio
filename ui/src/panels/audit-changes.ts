// The code piece by piece: what there is to read, and what has changed between two versions of it.
import { toFunctionSignature, type AbiFunction } from 'viem'
import { units, type Unit } from '../lib/solidity'
import type { Contract } from '../types'
import type { Issue, Surface } from './audit-model'

export const KEPT = 'audit/baseline.json'

export interface Variable { name: string; slot: string; offset: number; type: string }
/** A version of the code that later ones are held against. */
export interface Kept {
  version: 1
  at: number
  /** What its owner calls it, such as a commit. */
  label: string
  /** Every source, by path. */
  files: Record<string, string>
  /** By `path:Name`. Empty if it came from another folder, as the app has not built it. */
  contracts: Record<string, { storage: Variable[]; interface: string[] }>
}

export function parseKept(text: string): Kept {
  const bad = (): never => { throw new Error(`${KEPT} cannot be read. It was left as it is.`) }
  let d: any
  try { d = JSON.parse(text) } catch { bad() }
  const texts = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === 'string')
  // These get into the report as code, which nothing in them may end.
  const plain = (x: unknown): x is string[] => texts(x) && x.every((s) => /^[^`\p{Cc}]{1,2000}$/u.test(s))
  const object = (x: any) => !!x && typeof x === 'object' && !Array.isArray(x)
  if (!object(d) || d.version !== 1 || typeof d.label !== 'string' || !Number.isFinite(d.at) || !object(d.files) || !object(d.contracts) || !texts(Object.values(d.files))) bad()
  for (const c of Object.values<any>(d.contracts)) if (!object(c) || !plain(c.interface) || !Array.isArray(c.storage) || !c.storage.every((v: any) => object(v) && plain([v.name, v.slot, v.type]) && Number.isInteger(v.offset))) bad()
  return { version: 1, at: d.at, label: d.label.slice(0, 200), files: d.files, contracts: d.contracts }
}

/** What can be asked of a contract from outside, a line for each. */
function interfaceOf(c: Contract): string[] {
  const named = (i: any) => toFunctionSignature({ ...i, type: 'function', inputs: i.inputs ?? [] } as AbiFunction)
  return c.abi.flatMap((i: any) => {
    if (i.type === 'function') return [`function ${named(i)}${i.stateMutability === 'nonpayable' ? '' : ` ${i.stateMutability}`}${i.outputs?.length ? ` returns ${named({ ...i, name: '', inputs: i.outputs })}` : ''}`]
    return i.type === 'event' || i.type === 'error' ? [`${i.type} ${named(i)}`] : i.type === 'receive' || i.type === 'fallback' ? [`${i.type} ${i.stateMutability}`] : []
  }).sort()
}
const storageOf = (c: Contract): Variable[] => (c.storageLayout?.storage ?? []).map((v) => ({ name: v.label, slot: String(v.slot), offset: v.offset, type: c.storageLayout!.types?.[v.type]?.label ?? v.type }))

export const keep = (label: string, files: Record<string, string>, contracts: Contract[], at: number): Kept => ({
  version: 1, at, label, files,
  contracts: Object.fromEntries(contracts.filter((c) => c.source in files && c.kind !== 'interface').map((c) => [`${c.source}:${c.name}`, { storage: storageOf(c), interface: interfaceOf(c) }])),
})

// ---- function by function ----

export type Fate = 'changed' | 'new' | 'gone' | 'moved' | 'same'
export interface Piece extends Unit { file: string }
export interface Change { fate: Fate; was?: Piece; now?: Piece }
export const keyOf = (p: Pick<Piece, 'file' | 'id'>) => `${p.file}:${p.id}`

/** By text, as most files are the same from one look to the next. */
const cut = new Map<string, Unit[]>()
export function piecesOf(file: string, text: string): Piece[] {
  let all = cut.get(text)
  if (!all) {
    if (cut.size > 4000) cut.clear()
    cut.set(text, (all = units(text)))
  }
  return all.map((u) => ({ ...u, file }))
}
const pieces = (files: Record<string, string>): Piece[] => Object.entries(files).flatMap(([file, text]) => piecesOf(file, text))

/** Contracts in scope that are not in these files, such as one from outside of the project. Nothing can be said of them. */
export const unfound = (scope: string[], files: Record<string, string>) => scope.filter((id) => !reading([id], files).some((g) => g.name))

/** What is to be read of a file: not its imports, and nothing that does not run. */
export const toRead = (file: string, text: string) => piecesOf(file, text).filter((p) => p.id && p.kind !== 'interface')
/** The same of the contracts in scope, with the free functions of their files. */
export function reading(scope: string[], files: Record<string, string>): { file: string; name: string; pieces: Piece[] }[] {
  const names = new Map<string, string[]>()
  for (const id of scope) { const at = id.lastIndexOf(':'), file = id.slice(0, at); names.set(file, [...(names.get(file) ?? []), id.slice(at + 1)]) }
  return [...names].sort(([a], [b]) => a.localeCompare(b)).flatMap(([file, contracts]) => {
    const all = toRead(file, files[file] ?? ''), owner = (p: Piece) => (p.kind === 'function' && !p.id.split('(')[0].includes('.') ? '' : p.id.split('(')[0].split('.')[0])
    return [...new Set(all.map(owner))].filter((n) => !n || contracts.includes(n)).map((name) => ({ file, name, pieces: all.filter((p) => owner(p) === name) }))
  })
}

/** Everything in either version, once. What only moved, or only has other comments, is not changed. */
export function compare(before: Record<string, string>, after: Record<string, string>): Change[] {
  let old = pieces(before), left = pieces(after)
  const out: Change[] = []
  /** Pairs what has the same `key`, where each side has only one with it. */
  const pair = (key: (p: Piece) => string | undefined) => {
    const by = (list: Piece[]) => {
      const m = new Map<string, Piece[]>()
      for (const p of list) { const k = key(p); if (k !== undefined) m.set(k, [...(m.get(k) ?? []), p]) }
      return m
    }
    const olds = by(old), news = by(left), done = new Set<Piece>()
    for (const [k, [was, ...more]] of olds) {
      const [now, ...others] = news.get(k) ?? []
      if (!now || more.length || others.length) continue
      const here = was.file === now.file && was.id === now.id
      out.push({ fate: was.of !== now.of ? 'changed' : here ? 'same' : 'moved', was, now })
      done.add(was).add(now)
    }
    old = old.filter((p) => !done.has(p))
    left = left.filter((p) => !done.has(p))
  }
  pair(keyOf)
  // In another file, as in a project that was copied. Imports belong to their file.
  pair((p) => (p.id ? p.id : undefined))
  // The same code under another name. Very short ones are often alike by chance.
  pair((p) => (p.id.includes('.') && p.text.length > 60 ? p.of : undefined))
  // Other parameters.
  pair((p) => (p.id.includes('(') ? p.id.split('(')[0] : undefined))
  const gone = new Set(Object.keys(before).filter((f) => !(f in after))), fresh = new Set(Object.keys(after).filter((f) => !(f in before)))
  out.push(...old.filter((p) => p.id || !gone.has(p.file)).map((was): Change => ({ fate: 'gone', was })), ...left.filter((p) => p.id || !fresh.has(p.file)).map((now): Change => ({ fate: 'new', now })))
  const order: Fate[] = ['changed', 'new', 'gone', 'moved', 'same'], at = (c: Change) => c.now ?? c.was!
  return out.sort((a, b) => order.indexOf(a.fate) - order.indexOf(b.fate) || at(a).file.localeCompare(at(b).file) || at(a).line - at(b).line)
}

export const named = (p: Piece) => p.id || 'Imports and what else is outside of contracts'
/** Whether the code on a line of a file has changed or is new. Nothing if none of it has. */
export function touched(changes: Change[], file: string): ((line: number) => boolean) | undefined {
  const here = changes.filter((c) => c.now?.file === file)
  if (!here.some((c) => c.fate === 'changed' || c.fate === 'new')) return
  return (line) => {
    // A contract's own lines are those that no function of it has.
    const around = here.filter((c) => c.now!.line <= line && line <= c.now!.endLine).sort((a, b) => a.now!.endLine - a.now!.line - (b.now!.endLine - b.now!.line))[0]
    return around?.fate === 'changed' || around?.fate === 'new'
  }
}

/** Functions that can be called from outside and run a piece of code, as far as that is known. */
export const callers = (p: Piece, surface: Surface[] = []) => [...new Set(surface.flatMap((c) => c.entries.filter((e) => e.reach.includes(`${p.file}:${p.line}`)).map((e) => `${c.name}.${e.signature}`)))]
/** Findings about a piece of code, by the function that their code is in. */
export const about = (c: Change, issues: Issue[]) => issues.filter((i) => i.status !== 'rejected' && [c.was, c.now].some((p) => p && i.file === p.file && !!i.anchor && i.anchor.in === p.id))

// ---- storage and interface ----

const nameOf = (id: string) => id.slice(id.lastIndexOf(':') + 1)
/** Contracts that are in both versions: in the same file, or in another if only one has the name. */
function both(before: Kept['contracts'], after: Kept['contracts']) {
  const only = (all: Kept['contracts'], name: string) => { const ids = Object.keys(all).filter((id) => nameOf(id) === name); return ids.length === 1 ? ids[0] : undefined }
  return Object.keys(before).flatMap((id) => {
    const contract = nameOf(id), now = after[id] ?? (only(before, contract) && after[only(after, contract) ?? ''])
    return now ? [{ contract, was: before[id], now }] : []
  })
}

/** `danger`: what an upgraded proxy has in its storage would be read as something else. */
export interface Shift { contract: string; what: string; danger: boolean }
export function storageChanges(before: Kept['contracts'], after: Kept['contracts']): Shift[] {
  return both(before, after).flatMap(({ contract, was, now }) => {
    const [a, b] = [was.storage, now.storage]
    const place = (v: Variable) => `slot ${v.slot}${v.offset ? `, byte ${v.offset}` : ''}`
    const same = (v: Variable, w: Variable) => v.slot === w.slot && v.offset === w.offset
    const gap = (v: Variable) => /gap/i.test(v.name)
    const all: Shift[] = [], known = new Set<Variable>()
    for (const v of a) {
      const w = b.find((w) => w.name === v.name) ?? b.find((w) => same(v, w) && w.type === v.type && !a.some((x) => x.name === w.name))
      if (w) known.add(w)
      const say = (what: string, danger = !gap(v)) => all.push({ contract, what, danger })
      if (!w) say(`\`${v.name}\` is gone from ${place(v)}`)
      else if (!same(v, w)) say(`\`${v.name}\` was at ${place(v)} and is at ${place(w)}`)
      else if (v.type !== w.type) say(`\`${v.name}\` at ${place(v)} was \`${v.type}\` and is \`${w.type}\``)
      else if (v.name !== w.name) say(`\`${v.name}\` at ${place(v)} is called \`${w.name}\` now`, false)
    }
    for (const w of b) if (!known.has(w)) all.push({ contract, what: `\`${w.name}\` is new at ${place(w)}`, danger: false })
    return all
  })
}

export interface Callable { contract: string; line: string; fate: 'new' | 'gone' }
export function interfaceChanges(before: Kept['contracts'], after: Kept['contracts']): Callable[] {
  return both(before, after).flatMap(({ contract, was, now }) => {
    const [a, b] = [was.interface, now.interface]
    return [...a.filter((l) => !b.includes(l)).map((line) => ({ contract, line, fate: 'gone' as const })), ...b.filter((l) => !a.includes(l)).map((line) => ({ contract, line, fate: 'new' as const }))]
  })
}

// ---- all of it ----

/** What is different from the version that was kept. */
export interface Since { label: string; at: number; changes: Change[]; storage: Shift[]; callable: Callable[] }
export function since(kept: Kept, files: Record<string, string>, built: Contract[]): Since {
  const now = keep('', files, built, 0).contracts
  return { label: kept.label, at: kept.at, changes: compare(kept.files, files), storage: storageChanges(kept.contracts, now), callable: interfaceChanges(kept.contracts, now) }
}
