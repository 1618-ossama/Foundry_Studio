// What a Solidity file consists of, read from its text alone. So it also works on code that does not compile.
import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'

/**
 * With comments, and strings unless they are to stay, as spaces: what is in them is not code. A string without an end
 * goes on to the end of its line. All of this file has to take time in proportion to the text, as anybody may have written it.
 */
export const blank = (text: string, keepStrings = false) =>
  text.replace(/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\\n]|\\.)*\\?(?:"|(?=\n)|$)|'(?:[^'\\\n]|\\.)*\\?(?:'|(?=\n)|$)/g, (m) => (keepStrings && m[0] !== '/' ? m : m.replace(/[^\n]/g, ' ')))
const tight = (s: string) => s.replace(/\s+/g, '')

export interface Block {
  kind: 'contract' | 'library' | 'interface' | 'function' | 'modifier'
  /** Of a function with the types of its parameters: `withdraw(uint256)`. */
  name: string
  abstract: boolean
  /** What stands between the name and the body. */
  head: string
  /** Where the body begins, if there is one. */
  body?: number
  start: number
  end: number
  line: number
  endLine: number
  /** The functions and modifiers of a contract. */
  blocks: Block[]
}

/** The parameters' types: `uint256 a, Key memory k` as `uint256,Key`. An `address payable` is an address to everyone else. */
function types(params: string) {
  const out = ['']
  let depth = 0
  for (const c of params) {
    if (c === '(') depth++
    if (c === ')') depth--
    if (c === ',' && !depth) out.push('')
    else out[out.length - 1] += c
  }
  return out.map((p) => tight(p.replace(/\b(memory|storage|calldata|payable)\b/g, ' ').trim().replace(/(\S)\s+[A-Za-z_$][\w$]*$/, '$1'))).join(',')
}

/** The contracts and free functions of a file, in order. */
export function outline(text: string): Block[] {
  const src = blank(text)
  const starts = [0]
  for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) starts.push(i + 1)
  const lineAt = (at: number) => {
    let low = 0, high = starts.length
    while (high - low > 1) { const mid = (low + high) >> 1; if (starts[mid] <= at) low = mid; else high = mid }
    return low + 1
  }
  const closes = new Map<number, number>(), round: number[] = [], curly: number[] = []
  for (let i = 0; i < src.length; i++) {
    const c = src[i], list = c === '(' || c === ')' ? round : c === '{' || c === '}' ? curly : undefined
    if (!list) continue
    if (c === '(' || c === '{') list.push(i)
    else if (list.length) closes.set(list.pop()!, i + 1)
  }
  /** Behind the bracket that closes the one at `open`. In a file that is being typed it may be missing. */
  const behind = (open: number) => closes.get(open) ?? src.length
  const read = (from: number, to: number): Block[] => {
    const item = /\b(?:(abstract\s+)?(contract|library|interface)\s+([A-Za-z_$][\w$]*)|(function|modifier)\s+([A-Za-z_$][\w$]*)|(constructor|receive|fallback)(?=\s*\())/g
    const out: Block[] = []
    item.lastIndex = from
    for (let m = item.exec(src); m && m.index < to; m = item.exec(src)) {
      let at = item.lastIndex, name = m[3] ?? m[5] ?? m[6]
      const contract = !!m[2]
      if (!contract) {
        while (/\s/.test(src[at] ?? '')) at++
        if (src[at] === '(') {
          const close = behind(at)
          if (m[4] === 'function') name += `(${types(src.slice(at + 1, close - 1))})`
          at = close
        }
      }
      let next = at
      while (next < src.length && src[next] !== '{' && src[next] !== ';') next++
      const body = src[next] === '{'
      if (contract && !body) continue
      const end = body ? behind(next) : Math.min(next + 1, src.length)
      out.push({
        kind: (m[2] ?? (m[4] === 'modifier' ? 'modifier' : 'function')) as Block['kind'], name, abstract: !!m[1], head: src.slice(at, next), body: body ? next : undefined,
        start: m.index, end, line: lineAt(m.index), endLine: lineAt(Math.max(m.index, end - 1)), blocks: contract ? read(next + 1, end) : [],
      })
      item.lastIndex = end
    }
    return out
  }
  return read(0, src.length)
}

/** The pieces of `s` between commas that are in no bracket. */
function pieces(s: string) {
  const out = ['']
  let depth = 0
  for (const c of s) {
    if ('([{'.includes(c)) depth++
    if (')]}'.includes(c)) depth--
    if (c === ',' && !depth) out.push('')
    else out[out.length - 1] += c
  }
  return out
}

/** A contract, the contracts it says it inherits from, and the state variables it declares itself. */
export interface Declared { name: string; bases: string[]; state: string[] }
export function declared(text: string): Declared[] {
  const src = blank(text)
  // `import {Base as Mine}`: what the file calls Mine is Base elsewhere.
  const real = new Map([...src.matchAll(/([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)/g)].map((m) => [m[2], m[1]]))
  return outline(text).filter((c) => c.kind === 'contract' && c.body !== undefined).map((c) => {
    const bases = pieces(/\bis\b([\s\S]*?)(?:\blayout\b|$)/.exec(c.head)?.[1] ?? '').flatMap((b) => /^\s*[\w$.]+/.exec(b)?.[0].trim().split('.').pop() ?? [])
    let rest = '', at = c.body! + 1
    for (const b of c.blocks) { rest += `${src.slice(at, b.start)};`; at = b.end }
    rest += src.slice(at, c.end - 1)
    // Without what is in braces, such as the members of a struct.
    let plain = '', depth = 0
    for (const c of rest) {
      if (c === '{') plain += depth++ ? '' : ';'
      else if (c === '}') depth = Math.max(0, depth - 1)
      else if (!depth) plain += c
    }
    const state = plain.split(';').flatMap((s) => {
      // The name is the last word before a value, if there is one. `=>` is part of a type.
      const left = /^(?:[^=]|=>)*/.exec(s)![0].trim()
      return /^(using|event|error|struct|enum|type)\b/.test(left) ? [] : /[\s\])]([A-Za-z_$][\w$]*)$/.exec(left)?.[1] ?? []
    })
    return { name: c.name, bases: bases.map((b) => real.get(b) ?? b), state }
  })
}

/**
 * The line of a function's last statement, if every call that succeeds gets to it: not if the function can also end
 * before it, or only fail there. What is inside an `if` or a loop belongs to that.
 */
export function mustReach(text: string, f: Block): number | undefined {
  if (f.body === undefined) return
  const src = blank(text)
  let depth = 0, fresh = true, last: number | undefined
  for (let i = f.body + 1; i < f.end - 1; i++) {
    const c = src[i]
    if (/\s/.test(c)) continue
    if (fresh && !depth && !/^(else|catch)\b/.test(src.slice(i, i + 6))) last = i
    fresh = false
    if (c === '{' || c === '(') depth++
    else if (c === '}' || c === ')') depth--
    if (!depth && (c === ';' || c === '}')) fresh = true
  }
  if (last === undefined || /\b(return|stop|selfdestruct)\b/.test(src.slice(f.body, last)) || /^(revert\b|(require|assert)\s*\(\s*false\b)/.test(src.slice(last, last + 40))) return
  return src.slice(0, last).split('\n').length
}

const hashOf = (s: string) => bytesToHex(sha256(utf8ToBytes(s))).slice(0, 16)

/** A piece of a file that is read and judged as a whole. */
export interface Unit {
  /** `Pool.borrow(uint256)`; `Pool` for what the contract declares besides its functions; nothing for what is outside of all. */
  id: string
  kind: Block['kind'] | 'rest'
  line: number
  endLine: number
  /** As an `Anchor` has it: the code without comments and spaces. */
  of: string
  text: string
}
/** Everything in a file is in one of these, and only in one. An interface is one, as nothing in it runs. */
export function units(text: string): Unit[] {
  const plain = blank(text, true)
  const unit = (id: string, kind: Unit['kind'], b: Pick<Block, 'line' | 'endLine'>, parts: [number, number][]): Unit => {
    const of = (s: string) => parts.map(([from, to]) => s.slice(from, to)).join('')
    // So that the first line is as far in as the others.
    let from = parts[0][0]
    while (' \t'.includes(text[from - 1] ?? '.')) from--
    return { id, kind, line: b.line, endLine: b.endLine, of: hashOf(tight(of(plain))), text: (text.slice(from, parts[0][0]) + of(text)).replace(/\n[ \t]*(?=\n[ \t]*\n)/g, '').trimEnd() }
  }
  /** What is left between `from` and `to` without these blocks. */
  const between = (from: number, to: number, blocks: Block[]) => [...blocks.map((b, k): [number, number] => [k ? blocks[k - 1].end : from, b.start]), [blocks.at(-1)?.end ?? from, to] as [number, number]]
  const top = outline(text)
  const out = top.flatMap((b) => {
    if (b.kind === 'function') return b.body === undefined ? [] : [unit(b.name, b.kind, b, [[b.start, b.end]])]
    const inner = b.kind === 'interface' ? [] : b.blocks.filter((f) => f.body !== undefined)
    return [unit(b.name, b.kind === 'interface' ? b.kind : 'rest', b, between(b.start, b.end, inner)), ...inner.map((f) => unit(`${b.name}.${f.name}`, f.kind, f, [[f.start, f.end]]))]
  })
  const outside = unit('', 'rest', { line: 1, endLine: text.split('\n').length }, between(0, text.length, top.filter((b) => b.kind !== 'function' || b.body !== undefined)))
  return outside.text.trim() ? [outside, ...out] : out
}

/** The code that something is about, by which its place is found again after an edit. */
export interface Anchor {
  /** The function it is in, such as `Vault.withdraw(uint256)`; else the contract; else nothing. */
  in: string
  /** What that function looks like, without comments and spaces, as a short hash. Outside of functions, the same of the line. */
  of: string
  /** The line, without comments and spaces. */
  code: string
  /** Which of several such lines in there, counted from 0. */
  nth: number
  /** Where in the line, as a scanner can mean two things on one. */
  at: number
}

/** Long enough to tell lines apart. */
const LONGEST = 300

/** Names places in a text by the code that is there, and finds them again in another version of it. */
export function places(text: string) {
  const plain = blank(text, true), lines = plain.split('\n'), raw = text.split('\n'), blocks = outline(text)
  /** By line, the first of these blocks that it belongs to. They are in order. */
  const byLine = (list: Block[]) => {
    const at: (Block | undefined)[] = []
    for (const b of list) for (let n = Math.max(b.line, at.length); n <= b.endLine; n++) at[n] = b
    return at
  }
  const outers = byLine(blocks), inners = byLine(blocks.flatMap((b) => b.blocks))
  const where = lines.map((_, k) => {
    const outer = outers[k + 1], inside = inners[k + 1], inner = outer && inside && inside.start >= outer.start && inside.end <= outer.end ? inside : undefined
    // What is said about a contract's first line is about the contract.
    return { in: [outer?.name, inner?.name].filter(Boolean).join('.'), block: inner ?? (outer && (outer.kind === 'function' || outer.line === k + 1) ? outer : undefined) }
  })
  const code = lines.map((l, k) => (tight(l) || tight(raw[k])).slice(0, LONGEST))
  const hashes = new Map<Block, string>()
  const of = (k: number) => {
    const { block } = where[k]
    if (!block) return hashOf(code[k])
    if (!hashes.has(block)) hashes.set(block, hashOf(tight(plain.slice(block.start, block.end))))
    return hashes.get(block)!
  }
  const alike = (a: Pick<Anchor, 'in' | 'code'>) => lines.flatMap((_, k) => (where[k].in === a.in && code[k] === a.code ? [k] : []))
  return {
    /** Lines and columns count from 1; without a column it is the whole line. */
    anchor(line: number, column = 0): Anchor | undefined {
      const k = line - 1
      if (!lines[k] && lines[k] !== '') return
      const a = { in: where[k].in, code: code[k] }
      return { ...a, of: of(k), nth: alike(a).indexOf(k), at: column ? tight(lines[k].slice(0, column - 1)).length : 0 }
    },
    /** `same`: the function is as it was. Nothing if there is no such line in it any more. */
    find(a: Anchor): { line: number; same: boolean } | undefined {
      const all = alike(a), k = all[a.nth] ?? all[0]
      return k === undefined ? undefined : { line: k + 1, same: of(k) === a.of && k === all[a.nth] }
    },
  }
}
export type Places = ReturnType<typeof places>
