// The app's side of the view protocol (version 1). Everything that arrives is untrusted.
import { errText } from '../lib/format'

export interface SendRequest { to?: `0x${string}`; data?: `0x${string}`; value: bigint }
export interface BridgeApi {
  rpc(method: string, params: unknown[]): Promise<unknown>
  contracts(): unknown
  selection(): unknown
  openPanel(panel: string): void
  openTx(hash: `0x${string}`): void
  send(tx: SendRequest): Promise<unknown>
}

const MAX_PARAMS = 128 << 10
const MAX_PENDING = 32

export function parseSend(p: Record<string, unknown>): SendRequest {
  const hex = (v: unknown, re: RegExp, what: string) => {
    if (v === undefined || v === null || v === '') return undefined
    if (typeof v !== 'string' || !re.test(v)) throw new Error(`send: ${what}`)
    return v as `0x${string}`
  }
  const extra = Object.keys(p).filter((k) => !['to', 'data', 'value'].includes(k))
  // The account and gas are chosen by the app, in its dialog.
  if (extra.length) throw new Error(`send: only to, data and value are accepted, not ${extra.join(', ')}`)
  const value = p.value ?? '0'
  if (typeof value !== 'string' || !/^(0x[0-9a-f]{1,64}|\d{1,78})$/i.test(value)) throw new Error('send: value is an amount of wei, as a string')
  return { to: hex(p.to, /^0x[0-9a-f]{40}$/i, 'to is not an address'), data: hex(p.data, /^0x([0-9a-f]{2})*$/i, 'data is not hex bytes'), value: BigInt(value) }
}

export function createBridge(o: {
  who: { plugin: string; view: string }
  /** The one window that may speak. */
  frame: () => unknown
  post: (message: unknown) => void
  api: BridgeApi
  /** A view document has started; earlier requests are void. */
  onHello: () => void
}) {
  let generation = 0
  let pending = 0
  async function run(method: string, p: Record<string, any>): Promise<unknown> {
    switch (method) {
      case 'rpc':
        if (typeof p.method !== 'string' || !Array.isArray(p.params ?? [])) throw new Error('rpc: expected a method name and a list of parameters')
        return o.api.rpc(p.method, p.params ?? [])
      case 'contracts':
        return o.api.contracts()
      case 'selection':
        return o.api.selection()
      case 'openPanel':
        if (typeof p.panel !== 'string') throw new Error('openPanel: expected a panel name')
        return o.api.openPanel(p.panel)
      case 'openTx':
        if (typeof p.hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(p.hash)) throw new Error('openTx: expected a transaction hash')
        return o.api.openTx(p.hash as `0x${string}`)
      case 'send':
        return o.api.send(parseSend(p))
      default:
        throw new Error(`unknown request "${method.slice(0, 40)}"`)
    }
  }
  return async function onMessage(e: { source: unknown; origin: string; data: any }) {
    const frame = o.frame()
    // A sandboxed frame has the origin "null"; anything else is not our view.
    if (!frame || e.source !== frame || e.origin !== 'null') return
    const m = e.data
    if (!m || typeof m !== 'object' || m.studio !== 1) return
    if (m.hello) {
      if (m.hello.plugin !== o.who.plugin || m.hello.view !== o.who.view) return
      generation++
      o.onHello()
      return
    }
    if (!generation || !Number.isSafeInteger(m.id) || typeof m.method !== 'string') return
    const at = generation
    const reply = (body: object) => at === generation && o.post({ studio: 1, id: m.id, ...body })
    if (pending >= MAX_PENDING) return void reply({ error: 'too many requests at once' })
    pending++
    try {
      const text = JSON.stringify(m.params ?? {})
      if (text.length > MAX_PARAMS) throw new Error('the request is too large')
      reply({ ok: (await run(m.method, JSON.parse(text) ?? {})) ?? null })
    } catch (err) {
      reply({ error: errText(err) })
    } finally {
      pending--
    }
  }
}
