// Installed plugins, as last read from disk.
import { create } from 'zustand'
import { call } from '../backend'
import { decodeCall, type Decoded } from '../lib/abi'
import { errText } from '../lib/format'
import { set, shared, type Label } from '../store'
import type { Contract } from '../types'
import { compileDecoders, type Compiled, type PluginInfo } from './decoders'

export const usePlugins = create<{ plugins: PluginInfo[] | null; error: string | null; decoded: Compiled }>(() => ({ plugins: null, error: null, decoded: compileDecoders([]) }))

export async function reloadPlugins() {
  try {
    const plugins = await call<PluginInfo[]>('plugins.list')
    // Names of a plugin that is off are only checked, so that Settings can say what is wrong with them.
    const { problems } = compileDecoders(plugins)
    usePlugins.setState({ plugins, error: null, decoded: { ...compileDecoders(plugins.filter((p) => p.state === 'on')), problems } })
    // Whatever shows decoded data subscribes to the labels.
    set((s) => ({ labels: { ...s.labels } }))
  } catch (e) {
    usePlugins.setState({ error: errText(e) })
  }
}

/** Plugin ABIs for data of `address`: those declared for it, and those not tied to an address. */
function pluginAbis(address: string | undefined) {
  const { byAddress, generic } = usePlugins.getState().decoded
  return { at: (address && byAddress[address.toLowerCase()]) || [], rest: generic }
}

/** What may decode data of `address`, best first: what it is known to be, the project, a plugin's ABI for just
 * this address, the labs (which have nothing to do with a strange address), and any other ABI of a plugin. */
export function candidates(address: string | undefined, labels: Record<string, Label>): Contract[] {
  const own = address ? shared.of(labels[address.toLowerCase()]) : undefined
  const { at, rest } = pluginAbis(address)
  const known = shared.known()
  return [...(own ? [own] : []), ...known.filter((c) => !c.lab), ...at, ...known.filter((c) => c.lab), ...rest]
}

export interface DecodedCall extends Decoded {
  abi: Contract['abi']
  /** Set when only the selector says what is being called: then no contract may be claimed. */
  guess?: string
}
export function decodeCallAt(address: string, input: `0x${string}`, labels: Record<string, Label>): DecodedCall | undefined {
  const from = candidates(address, labels).find((c) => decodeCall(input, [c]))
  if (!from) return
  const d = { ...decodeCall(input, [from])!, abi: from.abi }
  const own = shared.of(labels[address.toLowerCase()])
  if (from === own) return d
  const { plugin } = from as { plugin?: string }
  const source = plugin ? `the ABI “${from.name}” of the plugin ${plugin}` : `the ABI of ${from.name}${from.lab ? ', a built-in contract' : ''}`
  return { ...d, guess: `The name of the function comes from ${source}.${own ? '' : ' Which contract is at this address is not known.'}` }
}
