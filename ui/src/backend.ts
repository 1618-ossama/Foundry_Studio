// Two transports, one contract: Tauri IPC in the desktop app, HTTP + SSE against the dev bridge.
import type { Json } from './types'

export class BackendError extends Error {
  kind: string
  detail?: string
  code?: number
  data?: unknown
  constructor(e: { kind: string; message: string; detail?: string; code?: number; data?: unknown }) {
    super(e.message)
    this.kind = e.kind
    this.detail = e.detail
    this.code = e.code
    this.data = e.data
  }
}

export const isTauri = '__TAURI_INTERNALS__' in window

/**
 * What to do when the backend refuses to run anything of a project that is not trusted: puts the question
 * to the user, and says whether they agreed. The store sets it.
 */
export const trust: { ask: (e: BackendError) => Promise<boolean> } = { ask: async () => false }

/** What goes along with a request the user has confirmed. It names the attachment it was given for. */
export interface Consent { confirmed: number; remember?: boolean }
/**
 * The same for a request that would send to, or sign with, a node the app did not start: the answer is
 * what to repeat it with, or nothing for no. The store sets it.
 */
export const confirmation: { ask: (e: BackendError) => Promise<Consent | null> } = { ask: async () => null }

export async function call<T = Json>(method: string, params: unknown = {}): Promise<T> {
  try {
    return await request<T>(method, params)
  } catch (e) {
    const kind = (e as BackendError).kind
    // Trust comes first, and what it lets run may then ask about a send.
    if (kind === 'untrusted' && (await trust.ask(e as BackendError))) return call<T>(method, params)
    const consent = kind === 'unconfirmed' ? await confirmation.ask(e as BackendError) : null
    if (!consent) throw e
    return request<T>(method, { ...(params as object), ...consent })
  }
}

/** The same without a question to the user: what they would have to agree to is an error. */
export async function request<T = Json>(method: string, params: unknown = {}): Promise<T> {
  if (isTauri) {
    const { invoke } = await import('@tauri-apps/api/core')
    try {
      return await invoke<T>('rpc', { method, params })
    } catch (e) {
      throw new BackendError(typeof e === 'object' && e ? (e as never) : { kind: 'ipc', message: String(e) })
    }
  }
  let body: { ok?: T; err?: never }
  try {
    const r = await fetch('/rpc', { method: 'POST', headers: { 'x-studio': '1' }, body: JSON.stringify({ method, params }) })
    body = await r.json()
  } catch {
    throw new BackendError({ kind: 'ipc', message: 'Development backend is not running (cargo run -p studio-devserver)' })
  }
  if (body.err) throw new BackendError(body.err)
  return body.ok as T
}

type Handler = (payload: any) => void
const handlers = new Map<string, Set<Handler>>()

export function on(topic: string, h: Handler): () => void {
  if (!handlers.has(topic)) handlers.set(topic, new Set())
  handlers.get(topic)!.add(h)
  return () => void handlers.get(topic)!.delete(h)
}

const dispatch = (m: { topic: string; payload: unknown }) => handlers.get(m.topic)?.forEach((h) => h(m.payload))

/** Resolves once the event stream is live, so nothing emitted afterwards is missed. */
export async function connectEvents(): Promise<void> {
  if (isTauri) {
    const { listen } = await import('@tauri-apps/api/event')
    await listen<{ topic: string; payload: unknown }>('studio', (e) => dispatch(e.payload))
    return
  }
  const es = new EventSource('/events')
  es.onmessage = (e) => dispatch(JSON.parse(e.data))
  await new Promise<void>((r) => {
    es.onopen = () => r()
    setTimeout(r, 1500)
  })
}

/** While on, closing the window sends `app:close` instead. */
export async function guardClose(on: boolean) {
  if (!isTauri) return
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('guard_close', { on })
}
export async function quit() {
  if (!isTauri) return window.close()
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('quit')
}

/** `start` is where the dialog opens, if it is a folder; otherwise it opens in the home folder. */
export async function pickDirectory(title: string, start = ''): Promise<string | null> {
  if (!isTauri) return null // the browser cannot expose real paths; callers also offer a text field
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<string | null>('pick_directory', { title, start })
}
export async function pickFile(title: string, start: string, kind: string, extension: string): Promise<string | null> {
  if (!isTauri) return null
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<string | null>('pick_file', { title, start, kind, extension })
}
