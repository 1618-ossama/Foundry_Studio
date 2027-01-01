// What Foundry's own debugger says about variables, and which questions to put to it.
import type { StateAccount } from '../lib/chain'
import type { Step } from '../lib/evm'
import type { StorageLayout } from '../types'
import { CALLS, type Preimage } from './dbg-trace'

export interface Variable { name: string; type: string; value: string; /** Such as `stack+3` or `slot 0x0`. */ place: string | null }
export interface Compiled { optimizer: boolean; viaIr: boolean }
export interface Answer {
  /** Null if that run has no such step. */
  at: { step: number; last: number; pc: number; gas: number; function: string | null } | null
  seen: { locals: Variable[]; state: Variable[]; why: string | null; notes: string[] }
  printed: { name: string; found: Variable | null; why: string | null }[]
}

/** The number of each shown step in the whole run, of which `first` steps come before the part that is shown. */
export function numbers(steps: { gap?: number }[], first = 0): number[] {
  let at = first
  return steps.map((s) => (at += s.gap ?? 0, at++))
}

/**
 * The first of these steps at which another run is not the same: it is elsewhere, or has another word on top of its
 * stack. -1 if there is none. `theirs` has a line for each step with its pc and that word.
 */
export function parting(steps: Pick<Step, 'pc' | 'op' | 'stack'>[], theirs: string): number {
  const lines = theirs.split('\n')
  return steps.findIndex((s, k) => {
    const [pc, top = ''] = (lines[k] ?? '').split(' ')
    if (pc !== String(s.pc)) return true
    // What a call may use of the gas that is left. A node can set other limits than Foundry, and no variable has it.
    if (steps[k - 1]?.op === 'GAS' && CALLS.test(s.op)) return false
    return top !== (s.stack.length ? BigInt(s.stack[s.stack.length - 1]).toString(16) : '')
  })
}

/** What an account had, in decimal numbers. */
export interface Account { address: string; balance?: string; nonce?: string; code?: string; storage: [string, string][] }
const ZERO = `0x${'0'.repeat(64)}`
/** The accounts as they were before some transactions, from what each of them has changed. */
export function undo(changes: { pre: Record<string, StateAccount>; post: Record<string, StateAccount> }[]): Account[] {
  const back = new Map<string, { account: Account; slots: Map<string, string> }>()
  // The first of them has the last word.
  for (const { pre, post } of [...changes].reverse()) {
    for (const address of new Set([...Object.keys(pre), ...Object.keys(post)])) {
      const key = address.toLowerCase(), was = pre[address] ?? {}, is = post[address] ?? {}
      if (!back.has(key)) back.set(key, { account: { address, storage: [] }, slots: new Map() })
      const { account, slots } = back.get(key)!
      // What is not said of before, but of after, was zero.
      if (was.balance ?? is.balance) account.balance = BigInt(was.balance ?? 0).toString()
      if ((was.nonce ?? is.nonce) !== undefined) account.nonce = String(was.nonce ?? 0)
      if (is.code !== undefined) account.code = was.code ?? '0x'
      for (const slot of Object.keys({ ...was.storage, ...is.storage })) slots.set(slot, was.storage?.[slot as `0x${string}`] ?? ZERO)
    }
  }
  return [...back.values()].map(({ account, slots }) => ({ ...account, storage: [...slots] }))
}

const signed = (type: string) => /^t_int/.test(type)
/** A key of a mapping as one would write it. What is not told by its type stays a whole word. */
function key(word: string, type: string): string {
  const n = BigInt(`0x${word}`)
  if (/^t_(address|contract)/.test(type)) return `0x${word.slice(24)}`
  if (type === 't_bool') return n ? 'true' : 'false'
  if (/^t_(uint|enum)/.test(type)) return n < 1n << 64n ? n.toString() : `0x${n.toString(16)}`
  if (signed(type) && n >> 255n) return (n - (1n << 256n)).toString()
  return signed(type) ? n.toString() : `0x${word}`
}

/** The entries of mappings that a run has worked out the slots of, as they are looked up: `balanceOf[0x…]`. */
export function entries(layout: StorageLayout | undefined, seen: Preimage[], most = 60): string[] {
  const types = layout?.types ?? {}
  const at = new Map<bigint, { name: string; type: string }>()
  for (const v of layout?.storage ?? []) if (types[v.type]?.encoding === 'mapping') at.set(BigInt(v.slot), { name: v.label, type: v.type })
  const out = new Set<string>()
  // A nested mapping is hashed from the outside in, so its outer entry is known by then.
  for (const p of seen) {
    if (p.data.length !== 128) continue
    const outer = at.get(BigInt(`0x${p.data.slice(64)}`)), t = outer && types[outer.type]
    if (!t?.key || !t.value) continue
    const name = `${outer!.name}[${key(p.data.slice(0, 64), t.key)}]`
    if (types[t.value]?.encoding === 'mapping') at.set(BigInt(p.hash), { name, type: t.value })
    else if (out.size < most) out.add(name)
  }
  return [...out]
}

/** Values that Foundry gives in words of its own. */
export type Shown = { text: string; real: boolean }
export function shown(value: string): Shown {
  if (value === '<unavailable>') return { text: 'no value here', real: false }
  const list = /^<(\d+) element\(s\); index it with \[i\]>$/.exec(value)
  if (list) return { text: `${list[1]} element${list[1] === '1' ? '' : 's'}`, real: false }
  return { text: value, real: !/^<.*>$/s.test(value) }
}

/** State variables with a value, and the names of those the run has not touched so far. */
export function sorted({ seen, printed }: Answer): { known: Variable[]; untouched: string[] } {
  const waits = (v: Variable) => /^<(unknown|mapping)\b/.test(v.value)
  const found = printed.flatMap((p) => (p.found && !waits(p.found) ? [p.found] : []))
  const inside = (name: string) => found.filter((v) => v.name.startsWith(`${name}[`))
  return {
    known: seen.state.flatMap((v) => (waits(v) ? inside(v.name) : [v, ...inside(v.name)])),
    untouched: seen.state.filter((v) => waits(v) && !inside(v.name).length).map((v) => v.name),
  }
}

/** Of state variables or their names, those that `own` lists, in that order, and the others. */
export function apart<T>(list: T[], name: (v: T) => string, own: string[] = []): [T[], T[]] {
  const at = (v: T) => own.indexOf(name(v).split(/[[.]/)[0])
  return [list.filter((v) => at(v) >= 0).sort((a, b) => at(a) - at(b)), list.filter((v) => at(v) < 0)]
}

/** Names whose value is not what it was. One that has just come up has not changed. */
export function changed(before: Variable[], now: Variable[]): Set<string> {
  const old = new Map(before.map((v) => [v.name, v.value]))
  return new Set(now.filter((v) => old.has(v.name) && old.get(v.name) !== v.value).map((v) => v.name))
}

export const sentence = (why: string): string => `${why[0].toUpperCase()}${why.slice(1)}${/[.!?]$/.test(why) ? '' : '.'}`
