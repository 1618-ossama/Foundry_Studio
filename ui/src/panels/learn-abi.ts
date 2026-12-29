import type { AbiParameter, Hex } from 'viem'

export interface Word { offset: number; hex: string; note: string; kind: 'head' | 'offset' | 'length' | 'data' }
type P = AbiParameter & { components?: readonly AbiParameter[] }

const array = (p: P) => {
  const m = p.type.match(/^(.*)\[(\d*)\]$/)
  return m && { item: { ...p, type: m[1] } as P, size: m[2] ? Number(m[2]) : undefined }
}
export const isDynamic = (p: P): boolean => {
  const a = array(p)
  if (a) return a.size === undefined || isDynamic(a.item)
  if (p.type === 'tuple') return (p.components ?? []).some(isDynamic)
  return p.type === 'string' || p.type === 'bytes'
}
const headBytes = (p: P): number => {
  if (isDynamic(p)) return 32
  const a = array(p)
  if (a) return a.size! * headBytes(a.item)
  return p.type === 'tuple' ? (p.components ?? []).reduce((n, c) => n + headBytes(c), 0) : 32
}

/** Explains every 32-byte word of ABI-encoded arguments (calldata without the selector). */
export function annotate(params: readonly AbiParameter[], body: Hex): Word[] {
  const hex = body.slice(2)
  const out: Word[] = []
  const word = (at: number) => hex.slice(at * 2, at * 2 + 64)
  const emit = (offset: number, kind: Word['kind'], note: string) => out.push({ offset, hex: word(offset), note, kind })

  const tuple = (items: { p: P; name: string }[], base: number) => {
    let head = base
    for (const { p, name } of items) {
      if (isDynamic(p)) {
        const rel = Number(BigInt(`0x${word(head)}`))
        emit(head, 'offset', `${name}: offset ${rel}, data at byte ${base + rel}`)
        value(p, name, base + rel)
      } else value(p, name, head)
      head += headBytes(p)
    }
  }
  const value = (p: P, name: string, at: number) => {
    const a = array(p)
    if (a) {
      let n = a.size
      let base = at
      if (n === undefined) {
        n = Number(BigInt(`0x${word(at)}`))
        emit(at, 'length', `${name}: length ${n}`)
        base += 32
      }
      tuple(Array.from({ length: n }, (_, i) => ({ p: a.item, name: `${name}[${i}]` })), base)
    } else if (p.type === 'tuple') {
      tuple((p.components ?? []).map((c, i) => ({ p: c, name: `${name}.${c.name || i}` })), at)
    } else if (p.type === 'string' || p.type === 'bytes') {
      const n = Number(BigInt(`0x${word(at)}`))
      emit(at, 'length', `${name}: ${n} byte${n === 1 ? '' : 's'} long`)
      for (let i = 0; i < n; i += 32) emit(at + 32 + i, 'data', `${name}: bytes ${i} to ${Math.min(n, i + 32) - 1}, right-padded`)
    } else emit(at, 'head', `${name} (${p.type})`)
  }
  tuple(params.map((p, i) => ({ p, name: p.name || `arg${i}` })), 0)
  return out.sort((a, b) => a.offset - b.offset)
}

/** Renders a parsed value the way `cast` expects it on the command line. */
export function toCast(p: AbiParameter, v: unknown): string {
  const a = array(p)
  if (a) return `[${(v as unknown[]).map((x) => toCast(a.item, x)).join(',')}]`
  const c = (p as P).components
  if (p.type === 'tuple' && c) return `(${c.map((x, i) => toCast(x, (v as Record<string, unknown>)[x.name || String(i)])).join(',')})`
  return String(v)
}
