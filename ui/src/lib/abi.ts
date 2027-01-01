import { decodeErrorResult, decodeEventLog, decodeFunctionData, decodeFunctionResult, isAddress, parseAbi, toFunctionSelector, type Abi, type AbiFunction, type AbiParameter, type Hex } from 'viem'
import type { Contract } from '../types'
import { eth } from './format'
import { ETH_EVENTS } from './names'

/** Turns form text into the JS value viem expects for `p`. Arrays and tuples are entered as JSON. */
export function parseArg(p: AbiParameter, raw: string): unknown {
  const text = raw.trim()
  const conv = (type: string, v: unknown, comps?: readonly AbiParameter[]): unknown => {
    const arr = type.match(/^(.*)\[(\d*)\]$/)
    if (arr) {
      if (!Array.isArray(v)) throw new Error(`${p.name || type}: expected an array like [1, 2]`)
      if (arr[2] && v.length !== Number(arr[2])) throw new Error(`${p.name || type}: expected ${arr[2]} items`)
      return v.map((x) => conv(arr[1], x, comps))
    }
    if (type === 'tuple') {
      const items = Array.isArray(v) ? v : (comps ?? []).map((c) => (v as Record<string, unknown>)[c.name!])
      return Object.fromEntries((comps ?? []).map((c, i) => [c.name || i, conv(c.type, items[i], (c as { components?: AbiParameter[] }).components)]))
    }
    if (/^u?int/.test(type)) return parseAmount(String(v), p.name || type)
    if (type === 'bool') {
      if (!/^(true|false|0|1)$/.test(String(v))) throw new Error(`${p.name || type}: expected true or false`)
      return v === true || v === 'true' || String(v) === '1'
    }
    if (type === 'address' && !isAddress(String(v), { strict: false })) throw new Error(`${p.name || type}: not an address`)
    if (type.startsWith('bytes') && !/^0x([0-9a-f]{2})*$/i.test(String(v))) throw new Error(`${p.name || type}: expected 0x-prefixed hex`)
    return v
  }
  const structured = p.type.includes('[') || p.type.startsWith('tuple')
  if (!structured) return conv(p.type, text)
  let v: unknown
  try {
    // Quote bare numbers and hex so large integers survive JSON.
    v = JSON.parse(text.replace(/"[^"]*"|\b(0x[0-9a-fA-F]+|\d+)\b/g, (m, bare) => (bare ? `"${m}"` : m)))
  } catch {
    throw new Error(`${p.name || p.type}: not valid JSON`)
  }
  return conv(p.type, v, (p as { components?: AbiParameter[] }).components)
}

/** Accepts 1000, 0xff, 1e18, 1_000 and unit suffixes such as "1.5 ether". */
export function parseAmount(s: string, name = 'value'): bigint {
  const t = s.replace(/_/g, '').trim()
  const m = t.match(/^(-?)(\d+)(?:\.(\d+))?(?:e(\d+))?\s*(ether|gwei|wei)?$/i)
  if (/^0x[0-9a-f]+$/i.test(t)) return BigInt(t)
  if (!m) throw new Error(`${name}: "${s}" is not a number`)
  const exp = Number(m[4] ?? 0) + { ether: 18, gwei: 9, wei: 0 }[(m[5] ?? 'wei').toLowerCase() as 'wei']!
  const frac = m[3] ?? ''
  if (frac.length > exp) throw new Error(`${name}: "${s}" has more decimals than the unit allows`)
  const v = BigInt(m[2] + frac) * 10n ** BigInt(exp - frac.length)
  return m[1] ? -v : v
}

export function formatValue(v: unknown): string {
  if (typeof v === 'bigint') return v.toString()
  if (Array.isArray(v)) return `[${v.map(formatValue).join(', ')}]`
  if (v && typeof v === 'object') return `{ ${Object.entries(v).map(([k, x]) => `${k}: ${formatValue(x)}`).join(', ')} }`
  return typeof v === 'string' && !v.startsWith('0x') ? JSON.stringify(v) : String(v)
}

export interface Named { name: string; type: string; value: string }
export interface Decoded { name: string; contract?: string; args: Named[]; /** The plugin whose ABI it is from. */ plugin?: string }

const named = (inputs: readonly AbiParameter[] | undefined, args: unknown): Named[] => {
  const list = Array.isArray(args) ? args : inputs?.map((i) => (args as Record<string, unknown> | undefined)?.[i.name!]) ?? []
  return (inputs ?? []).map((i, n) => ({ name: i.name || `arg${n}`, type: i.type, value: formatValue(list[n]) }))
}

type HasAbi = Pick<Contract, 'abi' | 'name'> & { plugin?: string }
const first = <T,>(cs: HasAbi[], f: (c: HasAbi) => T | undefined): T | undefined => {
  for (const c of cs) {
    try {
      const r = f(c)
      if (r) return r
    } catch {
      /* this ABI does not describe the data; try the next */
    }
  }
}

/** The name of the function with this selector. */
export const functionOf = (selector: Hex, cs: HasAbi[]): string | undefined =>
  first(cs, (c) => c.abi.find((i): i is AbiFunction => i.type === 'function' && toFunctionSelector(i) === selector)?.name)

/** All decoders take candidate contracts, best guess first. */
export const decodeCall = (data: Hex, cs: HasAbi[]): Decoded | undefined =>
  data.length < 10
    ? undefined
    : first(cs, (c) => {
        const d = decodeFunctionData({ abi: c.abi, data })
        const item = c.abi.find((i): i is AbiFunction => i.type === 'function' && toFunctionSelector(i) === data.slice(0, 10).toLowerCase())
        return { name: d.functionName, contract: c.name, args: named(item?.inputs, d.args) }
      })

export const decodeOutput = (input: Hex, output: Hex, cs: HasAbi[]): string | undefined =>
  first(cs, (c) => {
    const item = c.abi.find((i): i is AbiFunction => i.type === 'function' && toFunctionSelector(i) === input.slice(0, 10).toLowerCase())
    if (!item) return
    if (!item.outputs.length) return '()'
    return formatValue(decodeFunctionResult({ abi: [item], functionName: item.name, data: output }))
  })

const ETH_TRANSFER = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 amount)'])

export const decodeLog = (log: { address?: Hex; topics: Hex[]; data: Hex }, cs: HasAbi[]): Decoded | undefined =>
  first(log.address?.toLowerCase() === ETH_EVENTS ? [{ name: 'ETH', abi: ETH_TRANSFER }] : cs, (c) => {
    const d = decodeEventLog({ abi: c.abi, topics: log.topics as [Hex, ...Hex[]], data: log.data })
    const item = c.abi.find((i) => i.type === 'event' && i.name === d.eventName)
    const args = named((item as { inputs?: AbiParameter[] })?.inputs, d.args)
    return { name: String(d.eventName), contract: c.name, plugin: c.plugin, args: c.abi === ETH_TRANSFER ? args.map((a) => (a.name === 'amount' ? { ...a, type: 'wei', value: `${a.value} (${eth(a.value)})` } : a)) : args }
  })

/** How Forge's `vm` reports a failed assertion or a misused cheatcode. */
const CHEATCODE_ERROR: Abi = [{ type: 'error', name: 'CheatcodeError', inputs: [{ name: 'message', type: 'string' }] }]

export function decodeRevert(data: Hex | undefined, cs: HasAbi[]): string | undefined {
  if (!data || data === '0x') return undefined
  // viem always knows Error(string) and Panic(uint256), whatever the ABI.
  return first([...cs, { name: '', abi: CHEATCODE_ERROR }], (c) => {
    const d = decodeErrorResult({ abi: c.abi, data }) as { errorName: string; args?: unknown[] }
    if (d.errorName === 'Error' || d.errorName === 'CheatcodeError') return String(d.args?.[0])
    if (d.errorName === 'Panic') return `Panic(${PANICS[String(d.args?.[0])] ?? d.args?.[0]})`
    return `${d.errorName}(${(d.args ?? []).map(formatValue).join(', ')})${c.plugin ? `, by the plugin ${c.plugin}` : ''}`
  })
}

const PANICS: Record<string, string> = { 1: 'assertion failed', 17: 'arithmetic overflow', 18: 'division by zero', 33: 'invalid enum value', 49: 'pop on empty array', 50: 'index out of bounds', 65: 'out of memory' }
