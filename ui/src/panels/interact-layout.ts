import { hexToBytes, type AbiParameter, type Hex } from 'viem'

export type RegionKind = 'selector' | 'head' | 'offset' | 'length' | 'tail' | 'unknown'
export interface Region { at: number; hex: string; kind: RegionKind; label: string }

type Param = AbiParameter & { components?: readonly AbiParameter[] }
const array = (type: string) => type.match(/^(.*)\[(\d*)\]$/)
const dynamic = (p: Param): boolean => {
  const a = array(p.type)
  if (a) return !a[2] || dynamic({ ...p, type: a[1] })
  if (p.type === 'tuple') return (p.components ?? []).some(dynamic)
  return p.type === 'string' || p.type === 'bytes'
}
const headSize = (p: Param): number => {
  if (dynamic(p)) return 32
  const a = array(p.type)
  if (a) return Number(a[2]) * headSize({ ...p, type: a[1] })
  if (p.type === 'tuple') return (p.components ?? []).reduce((n, c) => n + headSize(c), 0)
  return 32
}

/**
 * Splits ABI-encoded bytes into labelled 32-byte words by walking the parameter types.
 * `selector` bytes at the front are kept apart; words the types do not reach are `unknown`.
 */
export function regions(data: Hex, params: readonly AbiParameter[] | undefined, selector: number): Region[] {
  const bytes = hexToBytes(data)
  const hex = data.slice(2)
  const body = Math.max(0, bytes.length - selector)
  const found = new Map<number, Region>()
  const word = (pos: number) => hex.slice((selector + pos) * 2, (selector + pos + 32) * 2)
  const put = (pos: number, kind: RegionKind, label: string) => {
    if (pos < body) found.set(pos, { at: pos, hex: word(pos), kind, label })
  }
  const num = (pos: number) => (pos + 32 <= body ? BigInt(`0x${word(pos)}`) : -1n)
  /** Offsets and lengths come from untrusted input: anything out of range ends that branch. */
  const index = (v: bigint) => (v >= 0n && v <= BigInt(body) ? Number(v) : undefined)
  let budget = 2000

  const seq = (ps: Param[], names: string[], base: number, tail: boolean) => {
    let pos = base
    ps.forEach((p, i) => {
      if (budget-- <= 0 || pos >= body) return
      if (dynamic(p)) {
        const off = index(num(pos))
        put(pos, 'offset', `${names[i]} offset → ${off === undefined ? 'out of range' : `0x${(base + off).toString(16)}`}`)
        if (off !== undefined) walk(p, names[i], base + off, true)
      } else walk(p, names[i], pos, tail)
      pos += headSize(p)
    })
  }
  const walk = (p: Param, name: string, pos: number, tail: boolean) => {
    const a = array(p.type)
    if (a) {
      let n = a[2] ? Number(a[2]) : index(num(pos))
      let base = pos
      if (!a[2]) {
        put(pos, 'length', `${name}.length${n === undefined ? ' out of range' : ` = ${n}`}`)
        base += 32
      }
      n = Math.min(n ?? 0, budget)
      seq(Array.from({ length: n }, () => ({ ...p, type: a[1] })), Array.from({ length: n }, (_, i) => `${name}[${i}]`), base, tail)
    } else if (p.type === 'tuple') {
      const cs = [...(p.components ?? [])]
      seq(cs, cs.map((c, i) => `${name}.${c.name || i}`), pos, tail)
    } else if (p.type === 'string' || p.type === 'bytes') {
      const n = index(num(pos))
      put(pos, 'length', `${name}.length${n === undefined ? ' out of range' : ` = ${n} bytes`}`)
      for (let i = 0; i < (n ?? 0); i += 32) put(pos + 32 + i, 'tail', `${name} data`)
    } else put(pos, tail ? 'tail' : 'head', `${name} : ${p.type}`)
  }

  if (params) seq([...params], params.map((p, i) => p.name || `arg${i}`), 0, false)
  const out: Region[] = selector && bytes.length >= selector ? [{ at: -selector, hex: hex.slice(0, selector * 2), kind: 'selector', label: 'selector' }] : []
  for (let pos = 0; pos < body; pos += 32) out.push(found.get(pos) ?? { at: pos, hex: word(pos), kind: 'unknown', label: hint(word(pos)) })
  return out
}

function hint(w: string): string {
  if (w.length < 64) return `${w.length / 2} trailing bytes`
  const v = BigInt(`0x${w}`)
  if (v < 1n << 64n) return `number ${v}`
  if (/^0{24}(?!0{8})/.test(w)) return 'looks like an address'
  const text = w.replace(/(00)+$/, '')
  if (text.length % 2 === 0 && /^([2-6][0-9a-f]|7[0-9a-e])+$/i.test(text)) return `text "${String.fromCharCode(...text.match(/../g)!.map((h) => parseInt(h, 16)))}"`
  return ''
}
