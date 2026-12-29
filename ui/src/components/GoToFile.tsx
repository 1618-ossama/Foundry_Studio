import { useEffect, useRef, useState } from 'react'
import { call } from '../backend'
import { filesOf, findFiles, type Entry } from '../panels/editor-files'
import { useEditor } from '../panels/editor-state'
import { get, guard, openFile } from '../store'
import { cx, dialogOpen, useDialog } from './ui'
import './GoToFile.css'

/** Ctrl+P: opens a file of the project by parts of its path. */
export default function GoToFile() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'p') return
      // In a shell it goes back in the history.
      if ((e.target as Element).closest?.('.xterm')) return
      e.preventDefault()
      e.stopPropagation()
      if (get().project && !dialogOpen()) setOpen(true)
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])
  return open && <Finder onClose={() => setOpen(false)} />
}

function Finder({ onClose }: { onClose: () => void }) {
  const [files, setFiles] = useState<string[] | null>(null)
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const recent = useEditor((s) => s.recent)
  const list = useRef<HTMLUListElement>(null)
  const { ref, leave } = useDialog(onClose)
  useEffect(() => {
    let live = true
    void guard(async () => {
      const tree = await call<Entry[]>('project.tree')
      if (live) setFiles(filesOf(tree))
    })
    return () => void (live = false)
  }, [])

  const found = findFiles(files ?? [], query, recent)
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView({ block: 'nearest' })
  }, [at, query])

  const pick = (path: string | undefined) => {
    if (!path) return
    leave()
    onClose()
    // Line 0 leaves the cursor of an open file where it is.
    openFile(path, 0)
  }
  return (
    <div className="modal-back top" onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); onClose() } }}>
      <div className="palette" ref={ref} role="dialog" aria-modal="true" aria-label="Go to file">
        <input autoFocus className="input" role="combobox" aria-label="File name" aria-expanded={found.length > 0} aria-controls="gtf-list" aria-autocomplete="list"
          aria-activedescendant={found[at] ? `gtf-${at}` : undefined} placeholder="Type parts of a file's path" spellCheck={false}
          value={query} onChange={(e) => { setQuery(e.target.value); setAt(0) }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') pick(found[at])
            else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setAt((at + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % Math.max(1, found.length))
            else return
            e.preventDefault()
          }} />
        <ul id="gtf-list" role="listbox" aria-label="Files" ref={list}>
          {found.map((path, n) => (
            <li key={path} id={`gtf-${n}`} role="option" aria-selected={n === at} className={cx('gtf-file', n === at && 'on')} title={path}
              onMouseDown={(e) => e.preventDefault()} onMouseMove={() => setAt(n)} onClick={() => pick(path)}>
              <span>{path.slice(path.lastIndexOf('/') + 1)}</span>
              <span className="muted ellipsis">{path.slice(0, Math.max(0, path.lastIndexOf('/')))}</span>
            </li>
          ))}
        </ul>
        {!found.length && <p className="muted gtf-note" role="status">{files ? 'No matching files' : 'Reading the project…'}</p>}
      </div>
    </div>
  )
}
