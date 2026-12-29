// A small client for the one language server Studio runs (`forge lsp`). The core owns the process
// and the framing; this is JSON-RPC: request ids, timeouts, cancellation and the handshake.
import { call, on } from '../backend'

export interface Pos { line: number; character: number }
export interface Range { start: Pos; end: Pos }
export interface Location { uri: string; range: Range }
export interface TextEdit { range: Range; newText: string }
export interface Diagnostic { range: Range; severity?: number; code?: string | number; message: string }
export interface WorkspaceEdit { changes?: Record<string, TextEdit[]>; documentChanges?: { textDocument?: { uri: string }; edits?: TextEdit[] }[] }

export const toUri = (root: string, path = '') => `file://${(path ? `${root}/${path}` : root).split('/').map(encodeURIComponent).join('/')}`

/** The project-relative path of a `file:` URI, or null for anything outside the project. */
export function fromUri(root: string, uri: string): string | null {
  if (!uri.startsWith('file:///')) return null
  let path: string
  try {
    path = decodeURIComponent(uri.slice(7))
  } catch {
    return null
  }
  if (!path.startsWith(`${root}/`)) return null
  const rel = path.slice(root.length + 1)
  return rel.split('/').some((s) => !s || s === '.' || s === '..') ? null : rel
}

/** The edits of a rename by file, or null if any of them would leave the project. */
export function editsByFile(root: string, edit: WorkspaceEdit): Map<string, TextEdit[]> | null {
  const files = new Map<string, TextEdit[]>()
  const all = edit.documentChanges?.map((c) => [c.textDocument?.uri, c.edits] as const) ?? Object.entries(edit.changes ?? {})
  for (const [uri, edits] of all) {
    const path = uri && fromUri(root, uri)
    // Creating, renaming and deleting files is not part of renaming a symbol.
    if (!path || !edits) return null
    files.set(path, [...(files.get(path) ?? []), ...edits])
  }
  return files
}

/** Comments are copied into hovers; an image there would make the window load a URL the code chose. */
export const withoutImages = (markdown: string) => markdown.replace(/!+\[/g, '[')

export class Client {
  private readonly id = Math.floor(Math.random() * 2 ** 48)
  private next = 0
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  private queue: Promise<unknown> = Promise.resolve()
  private off: (() => void)[] = []
  root = ''
  private closed = false
  capabilities: Record<string, any> = {}

  constructor(
    private readonly onNotify: (method: string, params: any) => void,
    /** Called once, and only if the client was not disposed by its owner. */
    private readonly onExit: (stoppedByUs: boolean, why: string) => void,
  ) {}

  async start() {
    this.off = [
      on('lsp:message', (m: { id: number; message: any }) => m.id === this.id && this.receive(m.message)),
      on('lsp:exit', (e: { id: number; stopped: boolean; code: number | null; error: string }) => {
        if (e.id !== this.id) return
        this.close()
        this.onExit(e.stopped, e.error || `forge lsp ended (exit ${e.code ?? 'by a signal'})`)
      }),
    ]
    this.root = (await call<{ root: string }>('lsp.start', { id: this.id })).root
    const rootUri = toUri(this.root)
    const r = await this.request('initialize', {
      processId: null,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: this.root.slice(this.root.lastIndexOf('/') + 1) }],
      capabilities: {
        textDocument: {
          hover: { contentFormat: ['markdown', 'plaintext'] },
          completion: { completionItem: { snippetSupport: true, documentationFormat: ['markdown', 'plaintext'] } },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          publishDiagnostics: { versionSupport: true },
          rename: { prepareSupport: true },
          signatureHelp: {},
        },
        workspace: { workspaceEdit: { documentChanges: true }, applyEdit: false },
      },
    }, undefined, 30_000)
    this.capabilities = r.capabilities
    this.notify('initialized', {})
  }

  /** Messages must arrive in the order they were made: an edit before the question about it. */
  private send(message: object): Promise<unknown> {
    const sent = this.queue.then(() => call('lsp.send', { id: this.id, message: { jsonrpc: '2.0', ...message } }))
    this.queue = sent.catch(() => {})
    return sent
  }

  notify(method: string, params: object) {
    // A lost change would leave the server answering from text that is not on screen.
    void this.send({ method, params }).catch((e: Error) => {
      if (this.closed) return
      this.dispose()
      this.onExit(false, e.message)
    })
  }

  request<T = any>(method: string, params: object, cancel?: { onCancellationRequested: (f: () => void) => unknown }, ms = 10_000): Promise<T> {
    const id = ++this.next
    return new Promise<T>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer)
        this.pending.delete(id)
      }
      const giveUp = (why: string) => {
        if (!this.pending.has(id)) return
        done()
        this.notify('$/cancelRequest', { id })
        reject(new Error(why))
      }
      const timer = setTimeout(() => giveUp('The language server took too long to answer. Try again.'), ms)
      this.pending.set(id, { resolve: (v) => (done(), resolve(v)), reject: (e) => (done(), reject(e)) })
      cancel?.onCancellationRequested(() => giveUp('Cancelled'))
      this.send({ id, method, params }).catch((e) => this.pending.get(id)?.reject(e))
    })
  }

  private receive(m: { id?: number; method?: string; params?: any; result?: unknown; error?: { message: string } }) {
    if (m.method === undefined) {
      const p = this.pending.get(m.id!)
      if (m.error) p?.reject(new Error(m.error.message))
      else p?.resolve(m.result ?? null)
    } else if (m.id === undefined) this.onNotify(m.method, m.params)
    else {
      // The server may ask for settings or to watch files. It never gets to edit anything itself.
      const result = m.method === 'workspace/configuration' ? m.params.items.map(() => null) : m.method === 'workspace/applyEdit' ? { applied: false } : null
      void this.send({ id: m.id, result }).catch(() => {})
    }
  }

  private close() {
    this.closed = true
    this.off.forEach((f) => f())
    for (const p of [...this.pending.values()]) p.reject(new Error('The language server stopped.'))
  }

  dispose() {
    this.close()
    // By id, so that it cannot reach a server started after this one.
    void call('lsp.stop', { id: this.id }).catch(() => {})
  }
}
