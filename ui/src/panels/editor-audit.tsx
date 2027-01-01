// What the audit says about the open file, beside its code: notes, questions and what has been read.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '../components/ui'
import { places } from '../lib/solidity'
import { openPanel, toast } from '../store'
import { keyOf, toRead, type Piece } from './audit-changes'
import { readState, unanswered, type Remark } from './audit-model'
import { RemarkView } from './audit-reading'
import { addRemark, markRead, typing, useAudit } from './audit-state'
import { monaco } from './editor-monaco'
import type { Tab } from './editor-state'
import './Audit.css'

type Editor = monaco.editor.IStandaloneCodeEditor
/** What is open at a line: what is noted there, or a new one being written. */
interface Open { line: number; writing?: Remark['kind'] }

const innermost = (pieces: Piece[], line: number) => pieces.filter((p) => p.line <= line && line <= p.endLine).sort((a, b) => a.endLine - a.line - (b.endLine - b.line))[0]

export function useAuditMarks(editor: { current: Editor | null }, tab: Tab | undefined): { status: ReactNode; popup: ReactNode } {
  const path = useAudit((s) => (s.audit && tab?.path.endsWith('.sol') && !tab.path.endsWith('.t.sol') ? tab.path : null))
  const remarks = useAudit((s) => s.audit?.remarks), read = useAudit((s) => s.audit?.read)
  const model = path ? tab!.model : null
  const [text, setText] = useState('')
  const [open, setOpen] = useState<Open | null>(null)

  // Behind what is typed: nobody reads marks while typing.
  useEffect(() => {
    if (!model) return
    let timer: ReturnType<typeof setTimeout> | undefined
    setText(model.getValue())
    setOpen(null)
    const sub = model.onDidChangeContent(() => {
      clearTimeout(timer)
      timer = setTimeout(() => setText(model.getValue()), 250)
    })
    return () => {
      clearTimeout(timer)
      sub.dispose()
    }
  }, [model])

  const pieces = useMemo(() => (path ? toRead(path, text) : []), [path, text])
  const here = useMemo(() => {
    const mine = (remarks ?? []).filter((r) => r.file === path)
    const now = mine.length ? places(text) : undefined
    return mine.flatMap((r) => { const line = r.anchor ? now!.find(r.anchor)?.line : r.line; return line ? [{ r, line }] : [] })
  }, [remarks, path, text])
  const state = (p: Piece) => readState(read ?? {}, keyOf(p), p.of)

  const act = (how: Remark['kind'] | 'read') => {
    const e = editor.current!, line = e.getPosition()!.lineNumber
    if (how !== 'read') return setOpen({ line, writing: how })
    const p = innermost(toRead(path!, e.getModel()!.getValue()), line)
    if (!p) return void toast('note', 'Nothing to read here: put the cursor in a contract or a function.', undefined, undefined, 'audit-mark')
    markRead([{ key: keyOf(p), of: p.of }], state(p) !== 'read')
  }
  const now = useRef({ act, here })
  now.current = { act, here }

  useEffect(() => {
    const e = editor.current!
    const command = (id: string, label: string, key: number, order: number, how: Remark['kind'] | 'read') => e.addAction({
      id, label, keybindings: [monaco.KeyMod.Alt | key], precondition: 'studioAudit', keybindingContext: 'studioAudit && !findWidgetVisible',
      contextMenuGroupId: '8_audit', contextMenuOrder: order, run: () => now.current.act(how),
    })
    const all = [
      command('studio.note', 'Write a note here', monaco.KeyCode.KeyN, 1, 'note'),
      command('studio.question', 'Write a question here', monaco.KeyCode.KeyQ, 2, 'question'),
      command('studio.read', 'Mark as read, or not', monaco.KeyCode.KeyR, 3, 'read'),
      e.onMouseDown((m) => {
        if (m.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !m.event.leftButton) return
        const line = m.target.position.lineNumber
        if (now.current.here.some((h) => h.line === line)) setOpen({ line })
      }),
    ]
    return () => all.forEach((d) => d.dispose())
  }, [editor])

  useEffect(() => {
    const e = editor.current!
    const on = e.createContextKey<boolean>('studioAudit', !!model)
    if (!model) return
    e.updateOptions({ glyphMargin: true })
    return () => {
      on.set(false)
      e.updateOptions({ glyphMargin: false })
    }
  }, [editor, model])

  useEffect(() => {
    if (!model) return
    const e = editor.current!
    const still = { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges }
    const shown = e.createDecorationsCollection()
    // Of each line, what is said about the smallest piece that it belongs to.
    const lines = new Map<number, string>()
    for (const p of [...pieces].sort((a, b) => b.endLine - b.line - (a.endLine - a.line))) for (let n = p.line; n <= p.endLine; n++) lines.set(n, state(p))
    const bars = [...lines].flatMap(([n, s]) => (s === 'unread' ? [] : [{ range: new monaco.Range(n, 1, n, 1), options: { ...still, linesDecorationsClassName: s === 'read' ? 'edt-read' : 'edt-reread' } }]))
    const glyphs = [...new Set(here.map((h) => h.line))].map((n) => {
      const all = here.filter((h) => h.line === n).map((h) => h.r)
      return {
        range: new monaco.Range(n, 1, n, 1),
        options: {
          ...still, glyphMarginClassName: `codicon codicon-${all.some(unanswered) ? 'question edt-asked' : 'comment'} edt-mark`,
          glyphMarginHoverMessage: all.map((r) => ({ value: `${r.kind === 'note' ? 'Note' : 'Question'}: ${r.text}${r.answer ? ` Answer: ${r.answer}` : ''}`.replace(/[\\`*_{}[\]<>()#!|]/g, '\\$&') })),
        },
      }
    })
    shown.set([...bars, ...glyphs])
    return () => shown.clear()
  }, [editor, model, pieces, here, read])

  const done = pieces.filter((p) => state(p) === 'read').length
  const close = () => {
    setOpen(null)
    editor.current?.focus()
  }
  const at = open && here.filter((h) => h.line === open.line).map((h) => h.r)
  return {
    status: path && pieces.length > 0 && <Button small kind="ghost" title="Functions, modifiers and declarations of this file that you have marked as read, with Alt+R. This opens the list of the audit." onClick={() => { useAudit.setState({ tab: 'reading' }); openPanel('audit') }}>Read {done} of {pieces.length}</Button>,
    popup: model && open && (open.writing || at!.length > 0) && (
      <AtLine key={`${open.line} ${open.writing}`} editor={editor.current!} line={open.line} onClose={close}>
        {open.writing
          ? <Write kind={open.writing} line={open.line} onDone={close} save={(text) => addRemark({ kind: open.writing!, text, file: path!, line: open.line, anchor: places(model.getValue()).anchor(open.line) })} />
          : <>{at!.map((r) => <RemarkView key={r.id} r={r} place={false} />)}<div className="row end"><Button small onClick={close}>Close</Button></div></>}
      </AtLine>
    ),
  }
}

/** Shows something below a line of the editor, or above it where there is no room. */
function AtLine({ editor, line, onClose, children }: { editor: Editor; line: number; onClose: () => void; children: ReactNode }) {
  const node = useMemo(() => { const d = document.createElement('div'); d.className = 'edt-remark'; return d }, [])
  const closing = useRef(onClose)
  closing.current = onClose
  useLayoutEffect(() => {
    const { BELOW, ABOVE } = monaco.editor.ContentWidgetPositionPreference
    const widget = { getId: () => 'studio.remark', getDomNode: () => node, getPosition: () => ({ position: { lineNumber: line, column: 1 }, preference: [BELOW, ABOVE] }), allowEditorOverflow: true }
    const keys = (e: KeyboardEvent) => {
      // What is typed here is not for the editor around it.
      e.stopPropagation()
      if (e.key === 'Escape') closing.current()
    }
    node.addEventListener('keydown', keys)
    editor.addContentWidget(widget)
    // Until it is drawn it is hidden, and cannot be given the focus.
    editor.render(true)
    node.querySelector('textarea')?.focus({ preventScroll: true })
    const size = new ResizeObserver(() => editor.layoutContentWidget(widget))
    size.observe(node)
    return () => {
      size.disconnect()
      node.removeEventListener('keydown', keys)
      editor.removeContentWidget(widget)
    }
  }, [editor, line, node])
  return createPortal(children, node)
}

function Write({ kind, line, save, onDone }: { kind: Remark['kind']; line: number; save: (text: string) => void; onDone: () => void }) {
  const [text, setText] = useState('')
  const draft = useRef({ text, save })
  draft.current = { text, save }
  const keep = () => {
    const { text, save } = draft.current
    draft.current.text = ''
    if (text.trim()) save(text.trim())
  }
  // Going to another file, or closing the project, must not lose what was written.
  useEffect(() => {
    typing.add(keep)
    return () => {
      typing.delete(keep)
      keep()
    }
  }, [])
  const what = kind === 'note' ? 'Note' : 'Question'
  return (
    <div className="stack" role="group" aria-label={`${what} at line ${line}`} onKeyDownCapture={(e) => {
      if (e.key === 'Escape') draft.current.text = ''
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      keep()
      onDone()
    }}>
      <b>{what} at line {line}</b>
      <textarea className="input" rows={3} aria-label={`${what} at line ${line}`} placeholder={kind === 'note' ? 'What you noticed here' : 'What has to be found out'} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="row"><Button small kind="primary" disabled={!text.trim()} title="Ctrl+Enter" onClick={() => { keep(); onDone() }}>Keep {what.toLowerCase()}</Button><Button small onClick={() => { draft.current.text = ''; onDone() }}>Cancel</Button></div>
    </div>
  )
}
