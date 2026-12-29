// Turns the decoder entries of installed plugins into address labels and ABIs. Data only.
import { parseAbiItem, type Abi } from 'viem'
import { errText } from '../lib/format'
import type { Contract } from '../types'

export interface Decoder { name: string; addresses: string[]; abi: unknown[] }
export interface PluginInfo {
  id: string
  name: string
  version: string
  description: string
  error: string | null
  view_error: string | null
  hash: string | null
  state: 'off' | 'on' | 'changed'
  commands: { title: string; tool: string; args: string[]; inputs: { name: string; label: string | null; default: string | null }[] }[]
  lessons: unknown[]
  decoders: Decoder[]
  views: { id: string; title: string; file: string }[]
}
export interface Compiled {
  labels: Record<string, { name: string; plugin: string }>
  byAddress: Record<string, Contract[]>
  /** Decoders not tied to an address. */
  generic: Contract[]
  problems: Record<string, string[]>
}

/** Solidity identifiers only: these names are shown as if the chain had said them. */
const plain = (params: unknown): boolean =>
  Array.isArray(params) && params.every((p) => /^[\w$]*$/.test(p?.name ?? '') && typeof p?.type === 'string' && /^[\w[\]]+$/.test(p.type) && (!p.components || plain(p.components)))

function item(raw: unknown): Abi[number] {
  const i = (typeof raw === 'string' ? parseAbiItem(raw) : raw) as { type?: string; name?: string; inputs?: unknown; outputs?: unknown }
  if (!['function', 'event', 'error'].includes(i?.type ?? '') || !/^[\w$]+$/.test(i.name ?? '') || !plain(i.inputs) || !plain(i.outputs ?? []))
    throw new Error('not a function, event or error')
  return { ...i, outputs: i.outputs ?? [] } as unknown as Abi[number]
}

export function compileDecoders(plugins: Pick<PluginInfo, 'id' | 'decoders'>[]): Compiled {
  const out: Compiled = { labels: {}, byAddress: {}, generic: [], problems: {} }
  for (const p of plugins) {
    for (const d of p.decoders ?? []) {
      const abi: Abi[number][] = []
      for (const raw of d.abi) {
        try {
          abi.push(item(raw))
        } catch (e) {
          ;(out.problems[p.id] ??= []).push(`${d.name}: ${JSON.stringify(raw).slice(0, 120)}: ${errText(e).split('\n')[0]}`)
        }
      }
      const contract = { name: d.name, plugin: p.id, abi, bytecode: '0x', deployedBytecode: '0x' } as unknown as Contract
      for (const address of d.addresses) {
        const a = address.toLowerCase()
        out.labels[a] ??= { name: d.name, plugin: p.id }
        if (abi.length) (out.byAddress[a] ??= []).push(contract)
      }
      if (!d.addresses.length && abi.length) out.generic.push(contract)
    }
  }
  return out
}
