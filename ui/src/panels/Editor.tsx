import { useEffect, useRef, useState } from 'react'
import { call } from '../backend'
import { Badge, Button, Check, cx, dialogOpen, Empty, Modal, Note, Spacer, Toolbar } from '../components/ui'
import { Icon } from '../components/Icon'
import { build, editorHooks, get, guard, openPanel, refreshFiles, useStore, type Diagnostic } from '../store'
import { fontFamily, languageFor, monaco } from './editor-monaco'
import { applyRename, pathOf, restart, useLsp, useRename } from './editor-lsp'
import RenamePreview from './RenamePreview'
import { isBusy, runFile, useTests } from './tests-state'
import { useTestMarks } from './editor-marks'
import { useAuditMarks } from './editor-audit'
import { jumped, step, type Place } from './editor-places'
import { escapeThenTab, indentWithTab, useTabMovesFocus } from './editor-tab'
import { closeTab, dirtyUnder, patchTab, readFile, tabAt, useEditor, type Tab } from './editor-state'
import './Editor.css'

let handledReveal = 0
const marked = new WeakMap<monaco.editor.ITextModel, Diagnostic[]>()
const opening = new Map<string, Promise<void>>()
let models = 0
/** The panel's own editor; previews have theirs. */
let main: monaco.editor.IStandaloneCodeEditor | null = null
let travelling = false

/** Where the cursor is. */
function here(): Place | null {
  const model = main?.getModel()
  const at = main?.getPosition()
  const t = useEditor.getState().tabs.find((t) => t.model === model)
  return t && at ? { path: t.path, line: at.lineNumber, column: at.column } : null
}

function open(path: string): Promise<void> {
  if (tabAt(path)) {
    useEditor.setState({ active: path })
    return Promise.resolve()
  }
  const root = get().project?.root
  const key = `${root}\n${path}`
  let p = opening.get(key)
  if (!p) {
    p = readFile(path)
      .then((text) => {
        if (get().project?.root !== root || tabAt(path)) return
        // Named after the file for the lists of references; numbered because a renamed tab keeps it.
        const model = monaco.editor.createModel(text, languageFor(path), monaco.Uri.from({ scheme: 'tab', path: `/${path}`, query: String(++models) }))
        model.onDidChangeContent(() => {
          const t = useEditor.getState().tabs.find((t) => t.model === model)
          if (t) patchTab(model, { dirty: model.getAlternativeVersionId() !== t.savedVersion })
        })
        useEditor.setState((s) => ({ tabs: [...s.tabs, { path, model, saved: text, savedVersion: model.getAlternativeVersionId(), dirty: false }], active: path }))
      })
      .finally(() => opening.delete(key))
    opening.set(key, p)
  }
  return p
}

/** Opens the file and puts the cursor there; `from` makes it a jump that Alt+Left takes back. */
async function goTo(path: string, line: number, column?: number, from?: Place | null) {
  await open(path)
  useEditor.setState({ active: path, goto: { path, line, column, from } })
}

/** One place back or forward. A file that was closed meanwhile opens again. */
async function travel(by: -1 | 1) {
  if (travelling || useEditor.getState().goto) return
  const next = step(useEditor.getState().places, here(), by)
  if (!next) return
  travelling = true
  try {
    useEditor.setState({ places: next.places })
    await goTo(next.to.path, next.to.line, next.to.column)
  } finally {
    travelling = false
  }
}

/** Replaces the buffer with what is on disk, as an undoable edit. */
function load(t: Tab, text: string) {
  if (t.model.getValue() !== text) t.model.pushEditOperations([], [{ range: t.model.getFullModelRange(), text }], () => null)
  patchTab(t.model, { saved: text, savedVersion: t.model.getAlternativeVersionId(), dirty: false, disk: undefined })
}

/** Reconciles open files with disk. Unsaved edits are never replaced without asking. */
async function sync() {
  for (const { path, model } of useEditor.getState().tabs) {
    const text = await readFile(path).catch(() => null)
    const t = tabAt(path)
    if (!t || t.model !== model || model.isDisposed()) continue
    if (text === null) {
      if (t.dirty) patchTab(model, { disk: 'deleted' })
      else closeTab(path)
    } else if (text === t.saved) {
      if (t.disk) patchTab(model, { disk: undefined })
    } else if (t.dirty) patchTab(model, { disk: 'changed' })
    else load(t, text)
  }
}

/** A save that lands during a build needs another build after it. */
let again: Promise<unknown> | null = null
function requestBuild() {
  if (!get().building) return void build(false, true)
  again ??= new Promise<void>((done) => {
    const off = useStore.subscribe((s) => {
      if (s.building) return
      off()
      again = null
      done()
      void build(false, true)
    })
  })
}

/** Returns false when the file changed on disk underneath the buffer; the banner then asks. */
async function save(path: string, force = false): Promise<boolean> {
  const t = tabAt(path)
  if (!t) return false
  const { model } = t
  const content = model.getValue()
  const version = model.getAlternativeVersionId()
  if (!force) {
    const disk = await readFile(path).catch(() => null)
    if (disk !== null && disk !== t.saved && disk !== content) {
      patchTab(model, { disk: 'changed' })
      return false
    }
  }
  await call('project.write', { path, content })
  if (!model.isDisposed()) patchTab(model, { saved: content, savedVersion: version, dirty: model.getAlternativeVersionId() !== version, disk: undefined })
  refreshFiles()
  return true
}

editorHooks.saveAll = async () => {
  for (const t of dirtyUnder()) if (!(await save(t.path))) throw new Error(`${t.path} was changed on disk by another program. Open it to choose which version to keep.`)
}

const buildable = (path: string) => /\.(sol|toml)$|(^|\/)remappings\.txt$/.test(path)

async function format(path: string) {
  const model = tabAt(path)?.model
  if (!model || !(await save(path))) return
  const version = model.getAlternativeVersionId()
  const r = await call<{ code: number; stderr: string }>('tool.run', { tool: 'forge', args: ['fmt', path] })
  if (r.code !== 0) throw Object.assign(new Error('forge fmt failed. Fix the syntax errors, then format again.'), { detail: r.stderr })
  const text = await readFile(path)
  const t = tabAt(path)
  // Typing during the run wins; sync() then raises the conflict banner.
  if (t?.model === model && model.getAlternativeVersionId() === version) load(t, text)
  refreshFiles()
}

editorHooks.format = format

/** Where a definition or reference in another file leads. */
monaco.editor.registerEditorOpener({
  openCodeEditor(_, resource, at) {
    const path = pathOf(resource)
    if (!path) return false
    const [line, column] = !at ? [1, 1] : 'startLineNumber' in at ? [at.startLineNumber, at.startColumn] : [at.lineNumber, at.column]
    const from = here()
    void guard(() => goTo(path, line, column, from))
    return true
  },
})

export default function Editor() {
  const project = useStore((s) => s.project)
  const reveal = useStore((s) => s.reveal)
  const fsVersion = useStore((s) => s.fsVersion)
  const diagnostics = useStore((s) => s.diagnostics)
  const tabs = useEditor((s) => s.tabs)
  const active = useEditor((s) => s.active)
  const goto = useEditor((s) => s.goto)
  const tab = tabs.find((t) => t.path === active)
  const [autoBuild, setAutoBuild] = useState(true)
  const [closing, setClosing] = useState<string | null>(null)
  const lsp = useLsp()
  const testing = useTests(isBusy)
  const rename = useRename((s) => s.plan)
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null)

  useEffect(() => {
    void call('store.get', { key: 'editor' }).then((v) => v && setAutoBuild(v.autoBuild !== false), () => {})
  }, [])

  useEffect(() => {
    const e = monaco.editor.create(host.current!, {
      model: null, theme: 'studio', automaticLayout: true, fontFamily, fontSize: 13, lineHeight: 20, tabSize: 4,
      minimap: { enabled: false }, glyphMargin: false, scrollBeyondLastLine: false, fixedOverflowWidgets: true, lineNumbersMinChars: 3, lineDecorationsWidth: 8,
      renderLineHighlight: 'line', overviewRulerBorder: false, padding: { top: 6 },
    })
    editor.current = main = e
    const leave = escapeThenTab(host.current!)
    return () => {
      leave()
      const model = e.getModel()
      if (model) patchTab(model, { view: e.saveViewState() })
      e.dispose()
      editor.current = main = null
    }
  }, [])

  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
      // Closing a tab leaves the focus nowhere. Elsewhere these keys belong to what has it.
      if (e.target !== document.body && !panel.current!.contains(e.target as Node)) return
      if (!panel.current!.checkVisibility({ visibilityProperty: true })) return
      // Also keeps the browser from going back a page.
      e.preventDefault()
      e.stopPropagation()
      void guard(() => travel(e.key === 'ArrowLeft' ? -1 : 1))
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])

  const model = tab?.model ?? null
  useEffect(() => {
    const e = editor.current!
    const previous = e.getModel()
    if (previous === model) return
    if (previous && !previous.isDisposed()) patchTab(previous, { view: e.saveViewState() })
    e.setModel(model)
    const view = useEditor.getState().tabs.find((t) => t.model === model)?.view
    if (view) e.restoreViewState(view)
  }, [model])

  useEffect(() => {
    if (!project || !reveal || reveal.at === handledReveal) return
    handledReveal = reveal.at
    const from = here()
    void guard(() => goTo(reveal.path, reveal.line, undefined, from))
  }, [reveal, project])

  useEffect(() => {
    if (!goto || goto.path !== active) return
    // The panel may only just have been brought to the front, so measure before scrolling.
    const frame = requestAnimationFrame(() => {
      const e = editor.current
      if (!e?.getModel()) return
      e.layout()
      if (goto.line) {
        e.setPosition({ lineNumber: goto.line, column: goto.column ?? 1 })
        e.revealLineInCenter(goto.line)
      }
      // Else the panel gets it when the dialog closes.
      if (!dialogOpen()) e.focus()
      const to = here()
      useEditor.setState((s) => ({ goto: null, places: goto.from !== undefined && to ? jumped(s.places, goto.from, to) : s.places }))
    })
    return () => cancelAnimationFrame(frame)
  }, [goto, active])

  useEffect(() => void sync(), [fsVersion])
  useEffect(() => {
    const focus = () => void sync()
    window.addEventListener('focus', focus)
    return () => window.removeEventListener('focus', focus)
  }, [])

  const paths = tabs.map((t) => t.path).join('\n')
  useEffect(() => {
    for (const t of useEditor.getState().tabs) {
      if (marked.get(t.model) === diagnostics) continue
      marked.set(t.model, diagnostics)
      monaco.editor.setModelMarkers(t.model, 'forge', diagnostics.filter((d) => d.file === t.path).map((d) => {
        const start = t.model.validatePosition({ lineNumber: d.line ?? 1, column: d.column ?? 1 })
        const end = t.model.getPositionAt(t.model.getOffsetAt(start) + (d.length ?? 0))
        return {
          severity: d.severity === 'error' ? monaco.MarkerSeverity.Error : d.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Info,
          message: d.message, source: 'forge', code: d.code,
          startLineNumber: start.lineNumber, startColumn: start.column, endLineNumber: end.lineNumber, endColumn: end.column,
        }
      }))
    }
  }, [diagnostics, paths])

  const saveAndBuild = async (path: string, force = false) => {
    if ((await save(path, force)) && autoBuild && buildable(path)) requestBuild()
  }
  const saved = async (t: Tab) => !t.dirty || save(t.path)
  /** The build that saving asks for comes after the tests, which compile only what they need. */
  const buildAfter = (t: Tab) => {
    if (t.dirty && autoBuild && !get().building && get().project === project) requestBuild()
  }
  const runTests = async (t: Tab) => {
    if (!(await saved(t))) return
    await runFile(t.path)
    buildAfter(t)
  }
  useTestMarks(editor, tab, saved, buildAfter)
  const audit = useAuditMarks(editor, tab)
  const tabMovesFocus = useTabMovesFocus()
  const toggleAuto = (v: boolean) => {
    setAutoBuild(v)
    void guard(() => call('store.set', { key: 'editor', value: { autoBuild: v } }))
  }
  const requestClose = (t: Tab) => (t.dirty ? setClosing(t.path) : closeTab(t.path))
  const outline = () => {
    editor.current?.focus()
    editor.current?.trigger('toolbar', 'editor.action.quickOutline', null)
  }
  const rewrite = async (save_: boolean) => {
    const plan = useRename.getState().plan
    useRename.setState({ plan: null })
    if (!plan) return
    await applyRename(plan.files, plan.from, open)
    if (!save_) return
    for (const f of plan.files) if (!(await save(f.path))) throw new Error(`${f.path} was changed on disk by another program. Open it to choose which version to keep.`)
    if (autoBuild) requestBuild()
  }
  const closingTab = tabs.find((t) => t.path === closing)
  const name = (p: string) => p.slice(p.lastIndexOf('/') + 1)
  const label = (p: string) => (tabs.some((t) => t.path !== p && name(t.path) === name(p)) ? p.split('/').slice(-2).join('/') : name(p))

  return (
    <div
      ref={panel}
      className="fill edt"
      onKeyDownCapture={(e) => {
        if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return
        e.preventDefault()
        e.stopPropagation()
        if (active) void guard(() => saveAndBuild(active))
      }}
    >
      {tab && (
        <>
          <div className="edt-tabs" role="tablist" aria-label="Open files">
            {tabs.map((t) => (
              <div key={t.path} className={cx('edt-tab', t.path === active && 'on')} onAuxClick={(e) => e.button === 1 && requestClose(t)}>
                <button type="button" role="tab" aria-selected={t.path === active} title={t.path} onClick={() => useEditor.setState({ active: t.path })}>
                  {label(t.path)}{t.dirty && <><i className="edt-dot" aria-hidden="true" /><span className="edt-sr">, unsaved</span></>}
                </button>
                <button type="button" className="edt-close" aria-label={`Close ${name(t.path)}`} onClick={() => requestClose(t)}><Icon name="cross" size={11} /></button>
              </div>
            ))}
          </div>
          <Toolbar>
            <span className="edt-path ellipsis mono muted" title={tab.path}>{tab.path}</span>
            <Spacer />
            {tabMovesFocus && <span role="status"><Button small title="Tab leaves the editor. Press Ctrl+M or this button to indent with Tab again." onClick={() => { indentWithTab(); editor.current?.focus() }}>Tab moves focus</Button></span>}
            {tab.path.endsWith('.sol') && lsp.state === 'starting' && <span className="muted" role="status">Starting language server…</span>}
            {tab.path.endsWith('.sol') && lsp.state === 'ready' && <Button small title="Jump to a symbol in this file (Ctrl+Shift+O)" onClick={outline}>Outline</Button>}
            {tab.path.endsWith('.sol') && lsp.state === 'failed' && (
              <span className="row" role="status" title={lsp.why}>
                <Badge tone="warning">No code intelligence</Badge>
                <Button small icon="refresh" title={`${lsp.why}\nStart the language server again`} onClick={restart}>Restart</Button>
              </span>
            )}
            {audit.status}
            <Check checked={autoBuild} onValue={toggleAuto}>Build on save</Check>
            {tab.path.endsWith('.t.sol') && <Button small icon="beaker" disabled={testing} title={testing ? 'Other tests are running' : 'Save this file and run its tests'} onClick={() => runTests(tab)}>Run tests</Button>}
            {tab.path.endsWith('.sol') && <Button small icon="code" onClick={async () => { await format(tab.path); if (autoBuild) requestBuild() }}>Format</Button>}
            <Button small icon="save" disabled={!tab.dirty} title="Save (Ctrl+S)" onClick={() => saveAndBuild(tab.path)}>Save</Button>
          </Toolbar>
          {tab.disk && (
            <Note tone="warning">
              <div className="row" role="alert">
                <span>{tab.disk === 'deleted' ? 'This file was deleted on disk.' : 'This file changed on disk while you had unsaved edits.'}</span>
                <Spacer />
                {tab.disk === 'changed' && <Button small onClick={async () => load(tab, await readFile(tab.path))}>Discard mine and reload</Button>}
                <Button small onClick={() => saveAndBuild(tab.path, true)}>{tab.disk === 'deleted' ? 'Save it again' : 'Overwrite with mine'}</Button>
              </div>
            </Note>
          )}
        </>
      )}
      <div className="edt-host" ref={host} hidden={!tab} />
      {audit.popup}
      {!tab && (project ? (
        <Empty icon="code" title="No file open"><p>Pick a file in the Explorer to start editing.</p><Button icon="folder" onClick={() => openPanel('explorer')}>Show Explorer</Button></Empty>
      ) : (
        <Empty icon="code" title="No project open"><p>Create or open a Foundry project to edit its files.</p><Button kind="primary" icon="folder" onClick={() => openPanel('explorer')}>Open a project</Button></Empty>
      ))}
      {rename && <RenamePreview {...rename} onClose={() => useRename.setState({ plan: null })} onApply={rewrite} />}
      {closingTab && (
        <Modal
          title="Unsaved changes"
          onClose={() => setClosing(null)}
          footer={
            <>
              <Button onClick={() => setClosing(null)}>Cancel</Button>
              <Button kind="danger" onClick={() => { setClosing(null); closeTab(closingTab.path) }}>Discard</Button>
              <Button kind="primary" onClick={async () => { setClosing(null); const p = closingTab.path; if (await save(p)) { closeTab(p); if (autoBuild && buildable(p)) requestBuild() } }}>Save and close</Button>
            </>
          }
        >
          <p>Save your changes to <span className="mono">{closingTab.path}</span> before closing it?</p>
        </Modal>
      )}
    </div>
  )
}
