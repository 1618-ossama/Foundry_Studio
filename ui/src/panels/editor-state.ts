// Open files live outside the Editor component so they survive the panel being closed, and so the
// Explorer can follow renames and deletes. Monaco is only imported for types: no bundle cost here.
import type * as Monaco from 'monaco-editor/editor/editor.api'
import { create } from 'zustand'
import { call } from '../backend'
import { useStore } from '../store'
import { NOWHERE, type Place, type Places } from './editor-places'

export interface Tab {
  path: string
  model: Monaco.editor.ITextModel
  /** The content last seen on disk, and the model version that matches it. */
  saved: string
  savedVersion: number
  dirty: boolean
  /** Disk no longer matches `saved` and there are unsaved edits to protect. */
  disk?: 'changed' | 'deleted'
  view?: Monaco.editor.ICodeEditorViewState | null
}

export const useEditor = create<{
  tabs: Tab[]
  active: string | null
  /** `line` 0 keeps the cursor. With `from`, getting there is a jump that can be taken back. */
  goto: { path: string; line: number; column?: number; from?: Place | null } | null
  places: Places
  /** Paths, the one looked at last first. */
  recent: string[]
}>(() => ({ tabs: [], active: null, goto: null, places: NOWHERE, recent: [] }))

export const tabAt = (path: string | null) => useEditor.getState().tabs.find((t) => t.path === path)

export const patchTab = (model: Monaco.editor.ITextModel, p: Partial<Tab>) =>
  useEditor.setState((s) => ({ tabs: s.tabs.map((t) => (t.model === model ? { ...t, ...p } : t)) }))

export const readFile = (path: string) => call<string>('project.read', { path })

const within = (path: string, root: string) => path === root || path.startsWith(`${root}/`)
export const dirtyUnder = (path?: string) => useEditor.getState().tabs.filter((t) => t.dirty && (!path || within(t.path, path)))

function remove(match: (t: Tab) => boolean) {
  const { tabs, active } = useEditor.getState()
  const keep = tabs.filter((t) => !match(t))
  const at = tabs.findIndex((t) => t.path === active)
  const next = keep.some((t) => t.path === active) ? active : (keep[Math.min(at, keep.length - 1)]?.path ?? null)
  useEditor.setState({ tabs: keep, active: next })
  for (const t of tabs) if (match(t)) t.model.dispose()
}
export const closeTab = (path: string) => remove((t) => t.path === path)
export const closeUnder = (path: string) => remove((t) => within(t.path, path))

export function renameUnder(from: string, to: string) {
  const move = (p: string) => (within(p, from) ? to + p.slice(from.length) : p)
  useEditor.setState((s) => ({
    tabs: s.tabs.map((t) => ({ ...t, path: move(t.path) })),
    active: s.active && move(s.active),
    places: { ...s.places, list: s.places.list.map((p) => ({ ...p, path: move(p.path) })) },
    recent: s.recent.map(move),
  }))
}

useStore.subscribe((s, prev) => {
  if (s.project?.root === prev.project?.root) return
  remove(() => true)
  useEditor.setState({ goto: null, places: NOWHERE, recent: [] })
})

useEditor.subscribe((s, prev) => {
  const path = s.active
  if (path && path !== prev.active && path !== s.recent[0]) useEditor.setState({ recent: [path, ...s.recent.filter((p) => p !== path)].slice(0, 20) })
})

useEditor.subscribe((s, prev) => {
  if (s.tabs === prev.tabs) return
  const unsaved = s.tabs.filter((t) => t.dirty).map((t) => t.path)
  if (unsaved.join('\n') !== useStore.getState().unsaved.join('\n')) useStore.setState({ unsaved })
})

// The browser build only; the desktop window asks through `app:close`.
window.addEventListener('beforeunload', (e) => {
  if (dirtyUnder().length) e.preventDefault()
})
