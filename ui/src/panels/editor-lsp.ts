// Connects Monaco to the Solidity language server: keeps the server's copy of every open file equal
// to the buffer (saved or not), and turns its answers into Monaco's providers and markers.
import type * as Monaco from 'monaco-editor/editor/editor.api'
import { create } from 'zustand'
import { Client, editsByFile, fromUri, toUri, withoutImages, type Diagnostic, type Location, type Range, type TextEdit } from '../lib/lsp'
import { on } from '../backend'
import { toast, useStore } from '../store'
import { monaco } from './editor-monaco'
import { readFile, tabAt, useEditor } from './editor-state'

export const useLsp = create<{ state: 'off' | 'starting' | 'ready' | 'failed'; why: string }>(() => ({ state: 'off', why: '' }))

/** A rename waiting for the user to look at it. */
export interface RenameFile { path: string; edits: { range: Monaco.IRange; text: string }[]; lines: { line: number; before: string; after: string }[] }
export const useRename = create<{ plan: { from: string; to: string; files: RenameFile[] } | null }>(() => ({ plan: null }))

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const isSol = (path: string) => path.endsWith('.sol')
const root = () => useStore.getState().project?.root

let client: Client | null = null
let crashes: number[] = []
/** The server analyses a little after a change (about 0.3 s), and answers from the old text until then. */
const SETTLE = 500
let changedAt = 0

interface Doc { path: string; uri: string; version: number; analysed: number; sub: Monaco.IDisposable }
const docs = new Map<Monaco.editor.ITextModel, Doc>()
const found = new Map<string, Diagnostic[]>()

function reset(state: 'off' | 'failed', why = '') {
  client?.dispose()
  client = null
  for (const [model, d] of docs) {
    d.sub.dispose()
    if (!model.isDisposed()) monaco.editor.setModelMarkers(model, 'solar', [])
  }
  docs.clear()
  found.clear()
  useLsp.setState({ state, why })
}

/** Starts the server once there is a Solidity file to serve. */
async function ensure() {
  if (client || useLsp.getState().state === 'failed' || !root() || !useEditor.getState().tabs.some((t) => isSol(t.path))) return
  const c: Client = new Client(
    (method, params) => c === client && method === 'textDocument/publishDiagnostics' && publish(params),
    (stopped, why) => {
      if (c !== client) return
      crashes = [...crashes.filter((t) => Date.now() - t < 60_000), ...(stopped ? [] : [Date.now()])]
      // Once by itself; a server that keeps dying is reported instead of restarted forever.
      reset(crashes.length > 1 ? 'failed' : 'off', why)
      void ensure()
    },
  )
  client = c
  useLsp.setState({ state: 'starting', why: '' })
  try {
    await c.start()
    if (c !== client) return
    useLsp.setState({ state: 'ready' })
    syncDocs()
  } catch (e) {
    if (c === client) reset('failed', (e as Error).message)
  }
}

export function restart() {
  crashes = []
  reset('off')
  void ensure()
}

function syncDocs() {
  if (useLsp.getState().state !== 'ready' || !client) return void ensure()
  const c = client
  const tabs = useEditor.getState().tabs.filter((t) => isSol(t.path))
  for (const [model, d] of docs) {
    if (tabs.some((t) => t.model === model && t.path === d.path)) continue
    d.sub.dispose()
    docs.delete(model)
    if (!model.isDisposed()) monaco.editor.setModelMarkers(model, 'solar', [])
    c.notify('textDocument/didClose', { textDocument: { uri: d.uri } })
  }
  for (const { model, path } of tabs) {
    if (docs.has(model)) continue
    const d: Doc = { path, uri: toUri(c.root, path), version: 1, analysed: 0, sub: { dispose() {} } }
    docs.set(model, d)
    changedAt = Date.now()
    c.notify('textDocument/didOpen', { textDocument: { uri: d.uri, languageId: 'solidity', version: 1, text: model.getValue() } })
    d.sub = model.onDidChangeContent(() => {
      changedAt = Date.now()
      c.notify('textDocument/didChange', { textDocument: { uri: d.uri, version: ++d.version }, contentChanges: [{ text: model.getValue() }] })
    })
    mark(model, d)
  }
}

function publish({ uri, version, diagnostics }: { uri: string; version?: number; diagnostics: Diagnostic[] }) {
  const path = client && fromUri(client.root, uri)
  if (!path) return
  found.set(path, diagnostics)
  for (const [model, d] of docs) {
    if (d.path !== path) continue
    d.analysed = version ?? d.analysed
    mark(model, d)
  }
}

const range = (r: Range): Monaco.IRange => ({ startLineNumber: r.start.line + 1, startColumn: r.start.character + 1, endLineNumber: r.end.line + 1, endColumn: r.end.character + 1 })
const position = (p: Monaco.IPosition) => ({ line: p.lineNumber - 1, character: p.column - 1 })

function mark(model: Monaco.editor.ITextModel, d: Doc) {
  // What the last build already says about a saved file is not said twice.
  const saved = !tabAt(d.path)?.dirty
  const built = useStore.getState().diagnostics.filter((x) => saved && x.file === d.path)
  const S = monaco.MarkerSeverity
  monaco.editor.setModelMarkers(model, 'solar', (found.get(d.path) ?? [])
    .filter((x) => !built.some((b) => b.line === x.range.start.line + 1 && (b.code ? b.code === String(x.code) : b.message === x.message)))
    .map((x) => ({ ...range(x.range), severity: [S.Error, S.Error, S.Warning, S.Info, S.Hint][x.severity ?? 1], message: x.message, code: x.code?.toString(), source: 'live check' })))
}

// ---- files the server points at that are not open ----

const PREVIEW = 'studio'
const previews = new Map<string, Monaco.editor.ITextModel>()
let refreshing = false

/** Monaco can only show or jump to a file it has a model of. */
async function modelFor(path: string): Promise<Monaco.editor.ITextModel> {
  const open = tabAt(path)?.model
  if (open) return open
  const text = await readFile(path)
  let model = previews.get(path)
  if (!model) {
    model = monaco.editor.createModel(text, 'sol', monaco.Uri.from({ scheme: PREVIEW, path: `/${path}` }))
    // The peek view can be typed in, but nothing would ever save it.
    const m = model
    m.onDidChangeContent(() => !refreshing && queueMicrotask(() => m.undo()))
    previews.set(path, m)
  } else if (model.getValue() !== text) {
    refreshing = true
    model.setValue(text)
    refreshing = false
  }
  return model
}

export const pathOf = (uri: Monaco.Uri) =>
  uri.scheme === PREVIEW ? uri.path.slice(1) : useEditor.getState().tabs.find((t) => t.model.uri.toString() === uri.toString())?.path

async function locations(c: Client, r: Location | Location[] | null): Promise<Monaco.languages.Location[]> {
  const all = r ? [r].flat() : []
  const inside = all.flatMap((l) => {
    const path = fromUri(c.root, l.uri)
    return path ? [{ path, range: range(l.range) }] : []
  })
  if (all.length && !inside.length) toast('info', 'That is in a file outside the project folder, so it cannot be opened here.')
  const models = new Map(await Promise.all([...new Set(inside.map((l) => l.path))].map(async (p) => [p, await modelFor(p)] as const)))
  return inside.map((l) => ({ uri: models.get(l.path)!.uri, range: l.range }))
}

// ---- providers ----

/** Asks about an open file once the server has caught up with it. Null if it cannot be asked. */
async function ask<T>(model: Monaco.editor.ITextModel, method: string, params: object, token?: Monaco.CancellationToken): Promise<T | null> {
  const d = docs.get(model)
  const c = client
  if (!d || !c) return null
  // Any file may be the one the answer depends on.
  while (Date.now() - changedAt < SETTLE && [...docs.values()].some((x) => x.analysed < x.version)) await sleep(40)
  if (token?.isCancellationRequested || c !== client) return null
  return c.request<T>(method, { textDocument: { uri: d.uri }, ...params }, token)
}

/** A provider that fails quietly: hovering a file must never produce an error message. */
const quiet = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => (...a: A) => f(...a).catch(() => null)

const goTo = (method: string) =>
  quiet(async (model: Monaco.editor.ITextModel, at: Monaco.Position, token: Monaco.CancellationToken) => {
    const c = client
    const r = await ask<Location[]>(model, method, { position: position(at) }, token)
    return c && locations(c, r)
  })

monaco.languages.registerDefinitionProvider('sol', { provideDefinition: goTo('textDocument/definition') })
monaco.languages.registerTypeDefinitionProvider('sol', { provideTypeDefinition: goTo('textDocument/typeDefinition') })
monaco.languages.registerImplementationProvider('sol', { provideImplementation: goTo('textDocument/implementation') })
monaco.languages.registerReferenceProvider('sol', {
  provideReferences: quiet(async (model, at, context, token) => {
    const c = client
    const r = await ask<Location[]>(model, 'textDocument/references', { position: position(at), context }, token)
    return c && locations(c, r)
  }),
})

const markdown = (x: string | { value: string; language?: string; kind?: string }) =>
  ({ value: withoutImages(typeof x === 'string' ? x : x.language ? `\`\`\`${x.language}\n${x.value}\n\`\`\`` : x.value) })

monaco.languages.registerHoverProvider('sol', {
  provideHover: quiet(async (model, at, token) => {
    const r = await ask<{ contents: any; range?: Range }>(model, 'textDocument/hover', { position: position(at) }, token)
    return r && { contents: [r.contents].flat().map(markdown), range: r.range && range(r.range) }
  }),
})

monaco.languages.registerDocumentHighlightProvider('sol', {
  provideDocumentHighlights: quiet(async (model, at, token) => {
    const r = await ask<{ range: Range; kind?: number }[]>(model, 'textDocument/documentHighlight', { position: position(at) }, token)
    return r && r.map((h) => ({ range: range(h.range), kind: (h.kind ?? 1) - 1 }))
  }),
})

interface Symbol_ { name: string; detail?: string; kind: number; range: Range; selectionRange: Range; children?: Symbol_[] }
const symbol = (s: Symbol_): Monaco.languages.DocumentSymbol => ({
  name: s.name, detail: s.detail ?? '', kind: s.kind - 1, tags: [], range: range(s.range), selectionRange: range(s.selectionRange), children: s.children?.map(symbol),
})
monaco.languages.registerDocumentSymbolProvider('sol', {
  provideDocumentSymbols: quiet(async (model, token) => (await ask<Symbol_[]>(model, 'textDocument/documentSymbol', {}, token))?.map(symbol)),
})

/** LSP numbers completion kinds differently from Monaco. */
const KINDS = ['Text', 'Method', 'Function', 'Constructor', 'Field', 'Variable', 'Class', 'Interface', 'Module', 'Property', 'Unit', 'Value', 'Enum', 'Keyword', 'Snippet', 'Color', 'File', 'Reference', 'Folder', 'EnumMember', 'Constant', 'Struct', 'Event', 'Operator', 'TypeParameter'] as const

interface Item { label: string; kind?: number; detail?: string; documentation?: string | { value: string }; insertText?: string; insertTextFormat?: number; filterText?: string; sortText?: string; textEdit?: TextEdit & { insert?: Range }; additionalTextEdits?: TextEdit[] }
type Suggestion = Monaco.languages.CompletionItem & { raw: Item }
const edit = (e: TextEdit) => ({ range: range(e.range), text: e.newText })

monaco.languages.registerCompletionItemProvider('sol', {
  triggerCharacters: ['.', '/', '"', "'", '*'],
  provideCompletionItems: quiet(async (model, at, context, token) => {
    const trigger = context.triggerCharacter
    const params = { position: position(at), context: { triggerKind: context.triggerKind + 1, triggerCharacter: trigger } }
    const items = async () => {
      const r = await ask<Item[] | { items: Item[] }>(model, 'textDocument/completion', params, token)
      return Array.isArray(r) ? r : (r?.items ?? [])
    }
    let list = await items()
    // A large project can take the server longer than the usual pause.
    if (!list.length && trigger === '.') {
      await sleep(SETTLE)
      list = await items()
    }
    const word = model.getWordUntilPosition(at)
    const here = { startLineNumber: at.lineNumber, endLineNumber: at.lineNumber, startColumn: word.startColumn, endColumn: at.column }
    return {
      suggestions: list.map((raw): Suggestion => ({
        label: raw.label,
        kind: monaco.languages.CompletionItemKind[KINDS[(raw.kind ?? 1) - 1] ?? 'Text'],
        detail: raw.detail,
        documentation: raw.documentation && markdown(raw.documentation),
        insertText: raw.textEdit?.newText ?? raw.insertText ?? raw.label,
        insertTextRules: raw.insertTextFormat === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
        filterText: raw.filterText,
        sortText: raw.sortText,
        range: raw.textEdit ? range(raw.textEdit.insert ?? raw.textEdit.range) : here,
        additionalTextEdits: raw.additionalTextEdits?.map(edit),
        raw,
      })),
    }
  }),
  resolveCompletionItem: async (item: Monaco.languages.CompletionItem) => {
    const c = client
    const r = c && (await c.request<Item>('completionItem/resolve', (item as Suggestion).raw).catch(() => null))
    return r ? { ...item, detail: r.detail ?? item.detail, documentation: r.documentation ? markdown(r.documentation) : item.documentation } : item
  },
})

monaco.languages.registerSignatureHelpProvider('sol', {
  signatureHelpTriggerCharacters: ['(', ','],
  provideSignatureHelp: quiet(async (model, at, token) => {
    const r = await ask<Monaco.languages.SignatureHelp>(model, 'textDocument/signatureHelp', { position: position(at) }, token)
    return r?.signatures.length ? { value: { ...r, activeSignature: r.activeSignature ?? 0, activeParameter: r.activeParameter ?? 0 }, dispose() {} } : null
  }),
})

/** Applies edits to a copy of the lines, to show what a rename would do. */
function preview(model: Monaco.editor.ITextModel, edits: RenameFile['edits']) {
  return [...new Set(edits.map((e) => e.range.startLineNumber))].sort((a, b) => a - b).map((line) => {
    const before = model.getLineContent(line)
    const after = edits.filter((e) => e.range.startLineNumber === line).sort((a, b) => b.range.startColumn - a.range.startColumn)
      .reduce((s, e) => s.slice(0, e.range.startColumn - 1) + e.text + s.slice(e.range.endColumn - 1), before)
    return { line, before: before.trim(), after: after.trim() }
  })
}

const reason = (e: unknown) => {
  const text = (e as Error).message
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${text.endsWith('.') ? '' : '.'}`
}

monaco.languages.registerRenameProvider('sol', {
  async resolveRenameLocation(model, at, token) {
    const word = model.getWordAtPosition(at)
    const none = (rejectReason: string) => ({ range: new monaco.Range(at.lineNumber, at.column, at.lineNumber, at.column), text: '', rejectReason })
    try {
      const r = await ask<Range | { range: Range }>(model, 'textDocument/prepareRename', { position: position(at) }, token)
      if (!r) return none(useLsp.getState().state === 'ready' ? 'This cannot be renamed.' : 'Rename needs the language server, which is not ready.')
      const at_ = range('start' in r ? r : r.range)
      return { range: at_, text: model.getValueInRange(at_) || (word?.word ?? '') }
    } catch (e) {
      return none(reason(e))
    }
  },
  async provideRenameEdits(model, at, to, token) {
    const none = (rejectReason: string) => ({ edits: [], rejectReason })
    const from = model.getWordAtPosition(at)?.word
    try {
      const r = await ask<Parameters<typeof editsByFile>[1]>(model, 'textDocument/rename', { position: position(at), newName: to }, token)
      const byFile = r && client && editsByFile(client.root, r)
      if (!from || !byFile) return none('This rename would change files outside the project, so it was not made.')
      const files = await Promise.all([...byFile].map(async ([path, list]): Promise<RenameFile> => {
        const m = await modelFor(path)
        const edits = list.map(edit)
        // Ranges from a server that is behind the text would cut the code apart.
        if (edits.some((e) => m.getValueInRange(e.range) !== from)) throw new Error('the language server is still catching up with your edits. Try again')
        return { path, edits, lines: preview(m, edits) }
      }))
      useRename.setState({ plan: { from, to, files: files.sort((a, b) => a.path.localeCompare(b.path)) } })
      return { edits: [] }
    } catch (e) {
      return none(reason(e))
    }
  },
})

/** Makes the previewed edits in the buffers, as one undo step per file. `open` makes a file a tab. */
export async function applyRename(files: RenameFile[], from: string, open: (path: string) => Promise<void>): Promise<void> {
  const active = useEditor.getState().active
  try {
    // Everything is opened and checked before anything changes, so a rename is never half done.
    for (const f of files) await open(f.path)
    const models = files.map((f) => tabAt(f.path)?.model)
    if (files.some((f, i) => !models[i] || f.edits.some((e) => models[i]!.getValueInRange(e.range) !== from))) {
      throw new Error('The files changed since the preview. Rename again.')
    }
    files.forEach((f, i) => {
      models[i]!.pushStackElement()
      models[i]!.pushEditOperations([], f.edits, () => null)
      models[i]!.pushStackElement()
    })
  } finally {
    useEditor.setState({ active })
  }
}

// ---- keeping up with the project ----

useEditor.subscribe((s, p) => {
  if (s.tabs === p.tabs) return
  syncDocs()
  for (const [model, d] of docs) mark(model, d)
})

let reindex = 0
/** Files changed on disk that the server has not been shown: it reads them again. */
function refresh() {
  clearTimeout(reindex)
  reindex = window.setTimeout(() => {
    if (useLsp.getState().state !== 'ready' || !client?.capabilities.executeCommandProvider?.commands.includes('solar.reindex')) return
    changedAt = Date.now()
    void client.request('workspace/executeCommand', { command: 'solar.reindex', arguments: [] }).catch(() => {})
  }, 300)
}
window.addEventListener('focus', refresh)
on('toolchain:updated', restart)

useStore.subscribe((s, p) => {
  if (s.project?.root !== p.project?.root) {
    crashes = []
    reset('off')
    useRename.setState({ plan: null })
    for (const m of previews.values()) m.dispose()
    previews.clear()
    // editor-state drops the old project's tabs in its own subscription, so only then look again.
    queueMicrotask(() => void ensure())
  } else if (s.fsVersion !== p.fsVersion) refresh()
  if (s.diagnostics !== p.diagnostics) for (const [model, d] of docs) mark(model, d)
})
syncDocs()
