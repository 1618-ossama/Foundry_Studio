import { FitAddon } from '@xterm/addon-fit'
import { Terminal, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { call, on } from '../backend'
import { Button, ErrorBox } from '../components/ui'
import { errText } from '../lib/format'
import './term-view.css'

type PtyEvent = { data: Uint8Array } | { code: number }
type Sink = (e: PtyEvent) => void

const sinks = new Map<number, Sink>()
// Output can arrive before the pty.open reply that tells us its id.
const early = new Map<number, PtyEvent[]>()
let opening = 0

function route(id: number, e: PtyEvent) {
  const sink = sinks.get(id)
  if (sink) sink(e)
  else if (opening) early.set(id, [...(early.get(id) ?? []), e])
}
on('pty:data', ({ id, data }) => route(id, { data: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) }))
on('pty:exit', ({ id, code }) => route(id, { code }))

async function openPty(kind: string, home: boolean, cols: number, rows: number, sink: Sink) {
  opening++
  try {
    const { id } = await call<{ id: number }>('pty.open', { kind, cols, rows, home })
    sinks.set(id, sink)
    early.get(id)?.forEach(sink)
    early.delete(id)
    return id
  } finally {
    if (!--opening) early.clear()
  }
}

function theme(): ITheme {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string) => css.getPropertyValue(name).trim()
  const colours = {
    black: v('--line-strong'), red: v('--critical-text'), green: v('--good-text'), yellow: v('--yellow-text'),
    blue: v('--blue-text'), magenta: v('--magenta-text'), cyan: v('--aqua-text'), white: v('--muted'),
  }
  const bright = Object.fromEntries(Object.entries(colours).map(([k, c]) => [`bright${k[0].toUpperCase()}${k.slice(1)}`, c]))
  return { ...colours, ...bright, brightBlack: v('--faint'), brightWhite: v('--text'), background: v('--bg'), foreground: v('--text'), cursor: v('--accent-text'), selectionBackground: v('--line-strong') }
}

/** The app claims these; they must not also reach the shell. Ctrl+K and Ctrl+B stay with the shell. */
const isAppShortcut = (e: KeyboardEvent) => e.key === 'F6' || (e.ctrlKey && (/^[1-6]$/.test(e.key) || (e.shiftKey && e.key === 'P')))

/** `run` enters each line of `code` at the Chisel prompt, as if typed. */
export interface TermHandle { run: (code: string) => void }

const pause = () => new Promise((r) => setTimeout(r, 80))

/** Chisel drops whatever is typed while it evaluates, so wait for its prompt before every line. */
async function enterLines(term: Terminal, send: (data: string) => void, output: () => number, code: string) {
  const atPrompt = () => {
    const b = term.buffer.active
    return b.getLine(b.baseY + b.cursorY)?.translateToString(true).trim() === '➜'
  }
  const settled = async (after: number) => {
    for (let i = 0, seen = 0; i < 400; i++) {
      await pause()
      seen = output() > after && atPrompt() ? seen + 1 : 0
      if (seen > 1) return true
    }
    return false
  }
  // Ctrl+E, Ctrl+U: drop whatever is half typed so each line runs on its own.
  send('\x05\x15')
  if (!(await settled(-1))) return
  for (const line of code.split('\n')) {
    const mark = output()
    send(`${line}\r`)
    if (!(await settled(mark))) return
  }
}

/**
 * One pty session in one xterm. Remount (change `key`) to start a new process. `onHome` offers a shell in the
 * home folder where one in the project was not allowed.
 */
export function TermView({ kind, label, home = false, onRestart, onHome, handle }: { kind: 'shell' | 'chisel'; label: string; home?: boolean; onRestart: () => void; onHome?: () => void; handle?: Ref<TermHandle> }) {
  const host = useRef<HTMLDivElement>(null)
  const enter = useRef<(code: string) => void>(() => {})
  const [exit, setExit] = useState<number | null>(null)
  const [error, setError] = useState<{ message: string; detail?: string; untrusted?: boolean } | null>(null)

  useImperativeHandle(handle, () => ({ run: (code) => enter.current(code) }), [])

  useEffect(() => {
    let disposed = false
    let cleanup = () => {}
    const start = async () => {
      // xterm measures the cell size on open, so the font has to be there first.
      await document.fonts.load('12.5px "IBM Plex Mono"').catch(() => {})
      if (disposed) return
      const term = new Terminal({ fontFamily: "'IBM Plex Mono', 'Symbols Nerd Font Mono', 'JetBrainsMono Nerd Font', 'MesloLGS NF', 'Hack Nerd Font', 'FiraCode Nerd Font', monospace", fontSize: 12.5, theme: theme(), cursorBlink: true, scrollback: 5000 })
      const fit = new FitAddon()
      term.loadAddon(fit)
      term.open(host.current!)
      term.textarea?.setAttribute('aria-label', label)
      // xterm draws nothing while it is off screen, and loses its place if it is resized then.
      let seen = true
      const refit = () => { if (seen && host.current?.clientWidth && host.current.clientHeight) fit.fit() }
      refit()
      // The panel was opened, and waited for this.
      if (document.activeElement === host.current!.closest('.panel')) term.focus()

      let id: number | null = null
      let done = false
      const fail = (e: unknown) => { const { detail, kind } = e as { detail?: string; kind?: string }; if (!disposed) setError({ message: errText(e), detail, untrusted: kind === 'untrusted' }) }
      let chunks = 0
      // Every request is chained on the previous one, so keystrokes reach the pty in order.
      let queue: Promise<unknown> = openPty(kind, home, term.cols, term.rows, (e) => {
        if ('data' in e) return void (disposed || term.write(e.data, () => chunks++))
        done = true
        if (!disposed) setExit(e.code)
      }).then((n) => { id = n }, fail)
      const request = (method: string, params: object) => {
        queue = queue.then(() => (id === null || done ? undefined : call(method, { id, ...params }))).catch(fail)
      }
      const send = (data: string) => request('pty.write', { data })
      let entering = Promise.resolve()
      enter.current = (code) => {
        term.focus()
        entering = entering.then(() => (disposed || done ? undefined : enterLines(term, send, () => chunks, code)))
      }
      term.onData(send)
      term.onResize(({ cols, rows }) => request('pty.resize', { cols, rows }))
      term.attachCustomKeyEventHandler((e) => {
        if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.key === 'C') {
          e.preventDefault()
          void navigator.clipboard?.writeText(term.getSelection())
          return false
        }
        return !isAppShortcut(e)
      })
      const watch = new ResizeObserver(refit)
      watch.observe(host.current!)
      const look = new IntersectionObserver((all) => { seen = all.at(-1)!.isIntersecting; refit() })
      look.observe(host.current!)
      cleanup = () => {
        watch.disconnect()
        look.disconnect()
        term.dispose()
        void queue.then(() => (id === null ? undefined : (sinks.delete(id), call('pty.close', { id })))).catch(() => {})
      }
    }
    void start()
    return () => { disposed = true; cleanup() }
  }, [kind, label, home])

  return (
    <div className="term-view">
      {error && <div className="term-banner"><ErrorBox error={error.message} detail={error.detail} /><Button small icon="refresh" onClick={onRestart}>Try again</Button>{error.untrusted && onHome && <Button small icon="terminal" onClick={onHome}>Open in home folder</Button>}</div>}
      {exit !== null && <div className="term-banner"><span>Process exited with code {exit}.</span><Button small icon="refresh" onClick={onRestart}>Restart</Button></div>}
      <div className="term-host"><div ref={host} /></div>
    </div>
  )
}
