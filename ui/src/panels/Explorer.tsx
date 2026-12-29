import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { call, isTauri, pickDirectory } from '../backend'
import { Icon } from '../components/Icon'
import { Button, cx, Empty, ErrorBox, Field, Input, Modal, Select, Spacer, Toolbar } from '../components/ui'
import { errText } from '../lib/format'
import { adoptProject, build, closeProject, openFile, openProject, refreshFiles, useStore, type Project } from '../store'
import { closeUnder, dirtyUnder, renameUnder, useEditor } from './editor-state'
import './Explorer.css'

interface Entry { name: string; path: string; children?: Entry[]; /** A hidden folder with too much in it to list. */ many?: boolean }
interface Hit { path: string; line: number; text: string }
type Dialog =
  | { kind: 'file' | 'folder'; dir: string }
  | { kind: 'rename' | 'delete'; entry: Entry }

const parentOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')))

export default function Explorer() {
  const project = useStore((s) => s.project)
  return project ? <Files key={project.root} project={project} /> : <NoProject />
}

// ---- no project ----

function useRecent() {
  const [recent, setRecent] = useState<string[]>([])
  useEffect(() => {
    void call('store.get', { key: 'recent' }).then((v) => Array.isArray(v) && setRecent(v), () => {})
  }, [])
  return recent
}

function NoProject() {
  const [dialog, setDialog] = useState<'new' | 'open' | null>(null)
  const recent = useRecent()
  return (
    <>
      <Empty icon="folder" title="No project open">
        <p>Start from a sample, or open a folder that has a foundry.toml.</p>
        <div className="row exp-center">
          <Button kind="primary" icon="plus" onClick={() => setDialog('new')}>New project</Button>
          <Button icon="folderOpen" onClick={() => setDialog('open')}>Open folder</Button>
        </div>
      </Empty>
      {dialog === 'new' && <NewProject recent={recent} onClose={() => setDialog(null)} />}
      {dialog === 'open' && <OpenFolder recent={recent} onClose={() => setDialog(null)} />}
    </>
  )
}

function DirectoryField({ label, value, onValue, hint }: { label: string; value: string; onValue: (v: string) => void; hint?: string }) {
  return (
    <div className="row end exp-dir">
      <Field label={label} hint={hint}><Input mono value={value} onValue={onValue} placeholder="/home/you/projects" /></Field>
      {isTauri && <Button onClick={async () => { const d = await pickDirectory(label, value); if (d) onValue(d) }}>Browse</Button>}
    </div>
  )
}

/** A modal form: Enter submits, and failures stay next to the fields. */
function FormModal({ title, action, kind = 'primary', disabled, run, onClose, children }: { title: string; action: string; kind?: 'primary' | 'danger'; disabled?: boolean; run: () => Promise<unknown>; onClose: () => void; children: ReactNode }) {
  const [error, setError] = useState<{ text: string; detail?: string }>()
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (disabled || busy) return
    setBusy(true)
    setError(undefined)
    try {
      await run()
      onClose()
    } catch (e) {
      setError({ text: errText(e), detail: (e as { detail?: string }).detail })
    }
    setBusy(false)
  }
  return (
    <Modal title={title} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button kind={kind} disabled={disabled || busy} onClick={submit}>{busy && <span className="spinner" />}{action}</Button></>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        {children}
        {error && <ErrorBox error={error.text} detail={error.detail} />}
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}

function NewProject({ recent, onClose }: { recent: string[]; onClose: () => void }) {
  const [samples, setSamples] = useState<{ id: string; title: string; description: string }[]>([])
  const [sample, setSample] = useState('starter')
  const [name, setName] = useState<string>()
  const [typed, setTyped] = useState<string>()
  const [usual, setUsual] = useState('')
  const [error, setError] = useState<string>()
  const parent = typed ?? (recent[0] ? parentOf(recent[0]) || '/' : usual)
  const folder = name ?? sample
  useEffect(() => {
    void call('project.samples').then(setSamples, (e) => setError(errText(e)))
    void call<string | null>('app.projects').then((d) => setUsual(d ?? ''), () => {})
  }, [])
  return (
    <FormModal
      title="New project"
      action="Create project"
      disabled={!samples.length || !folder.trim() || !parent.trim()}
      onClose={onClose}
      run={async () => {
        const project = await call<Project>('project.create', { sample, parent: parent.trim(), name: folder.trim() })
        await adoptProject(project)
        void build()
      }}
    >
      {error && <ErrorBox error={error} />}
      <Field label="Sample" hint={samples.find((s) => s.id === sample)?.description}>
        <Select value={sample} onValue={setSample} options={samples.map((s) => ({ value: s.id, label: s.title }))} />
      </Field>
      <Field label="Project name" hint="Letters, digits, '-', '_' and '.'"><Input mono autoFocus value={folder} onValue={setName} /></Field>
      <DirectoryField label="Parent directory" value={parent} onValue={setTyped} hint="The project is created in a new folder inside it." />
    </FormModal>
  )
}

function OpenFolder({ recent, onClose }: { recent: string[]; onClose: () => void }) {
  const [path, setPath] = useState('')
  return (
    <FormModal title="Open folder" action="Open" disabled={!path.trim()} onClose={onClose} run={() => openProject(path.trim())}>
      <DirectoryField label="Project folder" value={path} onValue={setPath} />
      {recent.length > 0 && (
        <div>
          <span className="field-label">Recent</span>
          <ul className="list exp-recent">
            {recent.map((r) => (
              <li key={r}><button type="button" className="mono" onClick={() => setPath(r)} onDoubleClick={() => void openProject(r).then(onClose, () => setPath(r))}>{r}</button></li>
            ))}
          </ul>
        </div>
      )}
    </FormModal>
  )
}

// ---- project files ----

/** Folders whose open state differs from the default, per project, kept while the panel is closed. */
const toggledByRoot = new Map<string, Set<string>>()
const openByDefault = (path: string) => !path.includes('/') && path !== 'lib' && (!path.startsWith('.') || path === '.github')

function Files({ project }: { project: Project }) {
  const fsVersion = useStore((s) => s.fsVersion)
  const current = useEditor((s) => s.active)
  const [tree, setTree] = useState<Entry[]>()
  const [error, setError] = useState<string>()
  const [toggled, setToggled] = useState(() => toggledByRoot.get(project.root) ?? new Set<string>())
  const [selected, setSelected] = useState<Entry>()
  const [searching, setSearching] = useState(false)
  const [dialog, setDialog] = useState<Dialog | null>(null)

  useEffect(() => {
    let live = true
    call<Entry[]>('project.tree').then(
      (t) => live && (setTree(t), setError(undefined)),
      (e) => live && setError(errText(e)),
    )
    return () => void (live = false)
  }, [fsVersion])

  const isOpen = (path: string) => openByDefault(path) !== toggled.has(path)
  const toggle = (path: string) => {
    const next = new Set(toggled)
    if (!next.delete(path)) next.add(path)
    toggledByRoot.set(project.root, next)
    setToggled(next)
  }
  // Show the file being edited, wherever it was opened from.
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!current) return
    const next = new Set(toggled)
    for (let d = parentOf(current); d; d = parentOf(d)) if (openByDefault(d) === next.has(d) && !next.delete(d)) next.add(d)
    toggledByRoot.set(project.root, next)
    setToggled(next)
    const frame = requestAnimationFrame(() => {
      const box = list.current?.getBoundingClientRect(), row = list.current?.querySelector('.exp-row.on')?.getBoundingClientRect()
      if (box && row && (row.top < box.top || row.bottom > box.bottom)) list.current!.scrollTop += row.top - box.top - box.height / 3
    })
    return () => cancelAnimationFrame(frame)
    // Only when another file becomes active: folders closed by hand stay closed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, tree === undefined])
  const dir = selected ? (selected.children ? selected.path : parentOf(selected.path)) : project.src
  const close = () => setDialog(null)

  const keys = (e: KeyboardEvent, entry: Entry) => {
    if (e.key === 'F2') setDialog({ kind: 'rename', entry })
    else if (e.key === 'Delete') setDialog({ kind: 'delete', entry })
    else if (entry.children && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && isOpen(entry.path) !== (e.key === 'ArrowRight')) toggle(entry.path)
    else return
    e.preventDefault()
  }

  const rows = (entries: Entry[], depth: number): ReactNode =>
    entries.map((e) => (
      <li key={e.path}>
        <div className={cx('exp-row', /(^|\/)\./.test(e.path) && 'exp-dotfile', e.path === current && 'on', e.path === selected?.path && 'sel')}>
          <button
            type="button"
            className="exp-name"
            style={{ paddingLeft: 8 + depth * 12 }}
            title={e.path}
            aria-expanded={e.children ? isOpen(e.path) : undefined}
            aria-current={e.path === current || undefined}
            onClick={() => { setSelected(e); if (e.children) toggle(e.path); else openFile(e.path) }}
            onKeyDown={(k) => keys(k, e)}
          >
            <span className={cx('exp-twist', e.children && isOpen(e.path) && 'open')}>{e.children && <Icon name="chevron" size={11} />}</span>
            <Icon name={e.children ? (isOpen(e.path) ? 'folderOpen' : 'folder') : 'file'} size={14} />
            <span className="ellipsis">{e.name}</span>
          </button>
          <span className="exp-actions">
            <Button small kind="ghost" icon="edit" aria-label={`Rename ${e.name}`} title="Rename or move (F2)" onClick={() => setDialog({ kind: 'rename', entry: e })} />
            <Button small kind="ghost" icon="trash" aria-label={`Delete ${e.name}`} title="Delete (Del)" onClick={() => setDialog({ kind: 'delete', entry: e })} />
          </span>
        </div>
        {e.children && isOpen(e.path) && (e.many ? <p className="exp-many">Too many files to list</p> : <ul>{rows(e.children, depth + 1)}</ul>)}
      </li>
    ))

  return (
    <div className="fill exp">
      <Toolbar>
        <strong className="ellipsis exp-title" title={project.root}>{project.name}</strong>
        <Spacer />
        <span className="exp-tools">
          <Button small kind="ghost" icon="plus" aria-label="New file" title="New file" onClick={() => setDialog({ kind: 'file', dir })} />
          <Button small kind="ghost" icon="folder" aria-label="New folder" title="New folder" onClick={() => setDialog({ kind: 'folder', dir })} />
          <Button small kind="ghost" icon="search" aria-label="Search in files" title="Search in files" aria-pressed={searching} onClick={() => setSearching(!searching)} />
          <Button small kind="ghost" icon="refresh" aria-label="Refresh files" title="Refresh" onClick={refreshFiles} />
          <Button small kind="ghost" icon="cross" aria-label="Close project" title="Close project" onClick={closeProject} />
        </span>
      </Toolbar>
      {searching ? (
        <Search onClose={() => setSearching(false)} />
      ) : (
        <div className="grow" ref={list} onClick={(e) => e.target === e.currentTarget && setSelected(undefined)}>
          {error && <div className="pad"><ErrorBox error={`Could not list files: ${error}`} /><Button icon="refresh" onClick={refreshFiles}>Try again</Button></div>}
          {!tree && !error && <Empty title="Loading files…" />}
          {tree && <ul className="exp-tree" aria-label="Project files">{rows(tree, 0)}</ul>}
        </div>
      )}
      {dialog?.kind === 'file' && <Create dir={dialog.dir} onClose={close} />}
      {dialog?.kind === 'folder' && <Create folder dir={dialog.dir} onClose={close} />}
      {dialog?.kind === 'rename' && <Rename entry={dialog.entry} onClose={close} onDone={() => setSelected(undefined)} />}
      {dialog?.kind === 'delete' && (
        <FormModal
          title={`Delete ${dialog.entry.children ? 'folder' : 'file'}`}
          action="Delete"
          kind="danger"
          onClose={close}
          run={async () => {
            await call('project.delete', { path: dialog.entry.path })
            closeUnder(dialog.entry.path)
            setSelected(undefined)
            refreshFiles()
          }}
        >
          <p>Delete <span className="mono">{dialog.entry.path}</span>{dialog.entry.children ? ' and everything inside it' : ''}? This cannot be undone.</p>
          {dirtyUnder(dialog.entry.path).length > 0 && <p className="bad">Unsaved editor changes will be lost.</p>}
        </FormModal>
      )}
    </div>
  )
}

const exists = (path: string) =>
  call('project.read', { path }).then(() => true, (e) => /Not a text file|larger than|Is a directory/i.test(errText(e)))

function Create({ folder, dir, onClose }: { folder?: boolean; dir: string; onClose: () => void }) {
  const [path, setPath] = useState(dir ? `${dir}/` : '')
  const clean = path.trim()
  return (
    <FormModal
      title={folder ? 'New folder' : 'New file'}
      action="Create"
      disabled={!clean || clean.endsWith('/')}
      onClose={onClose}
      run={async () => {
        if (await exists(clean)) throw new Error(`${clean} already exists. Choose another name.`)
        if (folder) await call('project.mkdir', { path: clean })
        else await call('project.write', { path: clean, content: clean.endsWith('.sol') ? '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n\n' : '' })
        refreshFiles()
        if (!folder) openFile(clean, clean.endsWith('.sol') ? 4 : 1)
      }}
    >
      <Field label="Path in project">
        <Input mono autoFocus value={path} onValue={setPath} onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)} />
      </Field>
    </FormModal>
  )
}

function Rename({ entry, onClose, onDone }: { entry: Entry; onClose: () => void; onDone: () => void }) {
  const [to, setTo] = useState(entry.path)
  const clean = to.trim()
  return (
    <FormModal
      title={`Rename ${entry.children ? 'folder' : 'file'}`}
      action="Rename"
      disabled={!clean || clean === entry.path}
      onClose={onClose}
      run={async () => {
        await call('project.rename', { from: entry.path, to: clean })
        renameUnder(entry.path, clean)
        onDone()
        refreshFiles()
      }}
    >
      <Field label="New path" hint="Change the folder part to move it. Imports are not rewritten.">
        <Input mono autoFocus value={to} onValue={setTo} onFocus={(e) => {
          // Preselect the base name without its extension.
          const start = entry.path.lastIndexOf('/') + 1
          const dot = entry.path.indexOf('.', start + 1)
          e.target.setSelectionRange(start, entry.children || dot < 0 ? entry.path.length : dot)
        }} />
      </Field>
    </FormModal>
  )
}

function Search({ onClose }: { onClose: () => void }) {
  const fsVersion = useStore((s) => s.fsVersion)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<{ query: string; hits: Hit[] }>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!query) return
    let live = true
    const t = setTimeout(() => {
      call<Hit[]>('project.search', { query }).then(
        (hits) => live && (setResult({ query, hits }), setError(undefined)),
        (e) => live && setError(errText(e)),
      )
    }, 200)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [query, fsVersion])
  const hits = query && result ? result.hits : []
  const files = [...new Set(hits.map((h) => h.path))]
  return (
    <>
      <div className="exp-search">
        <Input autoFocus aria-label="Search in files" placeholder="Search in files" value={query} onValue={setQuery} onKeyDown={(e) => e.key === 'Escape' && onClose()} />
        <div className="muted" role="status">
          {!query ? 'Searches text in every file except lib and hidden files such as .env.' : result?.query !== query ? 'Searching…' : !hits.length ? 'No matches. Try a shorter term.' : `${hits.length >= 300 ? 'First 300' : hits.length} match${hits.length === 1 ? '' : 'es'} in ${files.length} file${files.length === 1 ? '' : 's'}`}
        </div>
        {error && <ErrorBox error={`Search failed: ${error}`} />}
      </div>
      <div className="grow">
        {files.map((f) => (
          <div key={f}>
            <div className="exp-file mono ellipsis" title={f}>{f}</div>
            {hits.filter((h) => h.path === f).map((h) => (
              <button type="button" key={h.line} className="exp-hit mono" title={h.text} onClick={() => openFile(h.path, h.line)}>
                <span>{h.line}</span><span className="ellipsis">{h.text}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </>
  )
}
