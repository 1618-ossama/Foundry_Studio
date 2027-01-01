import { useEffect, useState } from 'react'
import { VISIBLE, type MessageKind, type Toast } from '../lib/messages'
import { allTests, counts, parseResult, testedNothing } from '../panels/tests-model'
import { dismissToast, openProblems, set, useStore, type Job } from '../store'
import { Icon, type IconName } from './Icon'
import { cx } from './ui'

const ICON: Record<MessageKind, IconName> = { error: 'cross', info: 'check', note: 'warning' }

/** An error stays. Anything else goes by itself, but not while somebody reads it. */
function Message({ toast }: { toast: Toast }) {
  const [over, setOver] = useState(false)
  const [focused, setFocused] = useState(false)
  const [open, setOpen] = useState(false)
  const stays = toast.kind === 'error' || over || focused || open
  useEffect(() => {
    if (stays) return
    // Longer where there is something to press, or to do.
    const id = setTimeout(() => dismissToast(toast.id), toast.kind === 'note' || toast.action ? 9000 : 3500)
    return () => clearTimeout(id)
  }, [toast, stays])
  return (
    <div className={cx('toast', toast.kind)} onMouseEnter={() => setOver(true)} onMouseLeave={() => setOver(false)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
      <Icon name={ICON[toast.kind]} />
      <div>
        {toast.text}{toast.times > 1 && <span className="count">{toast.times} times</span>}
        {toast.detail && <details onToggle={(e) => setOpen(e.currentTarget.open)}><summary>Details</summary><pre>{toast.detail}</pre></details>}
        {toast.action && <div><button type="button" className="toast-action" onClick={() => { toast.action!.run(); dismissToast(toast.id) }}>{toast.action.label}</button></div>}
      </div>
      <button type="button" aria-label="Dismiss" onClick={() => dismissToast(toast.id)}><Icon name="cross" size={12} /></button>
    </div>
  )
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts)
  const waiting = Math.max(0, toasts.length - VISIBLE)
  return (
    <div className="toasts" aria-live="polite">
      {waiting > 0 && (
        <div className="toasts-more">
          <span>{waiting} earlier error{waiting === 1 ? '' : 's'}</span>
          <button type="button" className="toast-action" onClick={() => openProblems('messages')}>Show in Messages</button>
          <button type="button" className="toast-action" onClick={() => set({ toasts: [] })}>Dismiss all</button>
        </div>
      )}
      {toasts.slice(-VISIBLE).map((t) => <Message key={t.id} toast={t} />)}
    </div>
  )
}

/** Runs that only the status bar and their own panel follow. A fuzzer's exit code is no verdict. */
function jobEnd(j: Job): string | undefined {
  const name = j.tool === 'medusa' ? 'Medusa' : j.tool === 'echidna' ? 'Echidna' : j.tool !== 'forge' ? undefined : j.args.includes('coverage') ? 'Coverage' : j.args.includes('--gas-report') ? 'Gas report' : undefined
  if (!name || j.args.includes('--version') || j.cancelled) return
  return `${name} ${j.tool === 'forge' && j.code !== 0 ? 'failed' : 'finished'}`
}

/**
 * Says to a screen reader how long runs ended. What a toast says is not said again: the toasts are
 * announced themselves. Each message is a node of its own, so that two in a row are both read.
 */
export function Outcomes() {
  const [said, setSaid] = useState<{ id: number; text: string }[]>([])
  useEffect(() => useStore.subscribe((s, before) => {
    const say = (text: string) => setSaid((all) => [...all.slice(-2), { id: (all.at(-1)?.id ?? 0) + 1, text }])
    if (s.lastBuild !== before.lastBuild) {
      const errors = s.diagnostics.filter((d) => d.severity === 'error').length
      if (s.lastBuild.state === 'ok') say('Build succeeded')
      if (s.lastBuild.state === 'errors') say(`Build failed: ${errors} error${errors === 1 ? '' : 's'}`)
    }
    const run = s.runs.at(-1)
    if (run && run.at !== before.runs.at(-1)?.at) {
      const tests = allTests(parseResult(run.result)), n = counts(tests), nothing = tests.filter(testedNothing).length
      say(`Tests: ${n.Success} passed${nothing ? `, of which ${nothing} tested nothing` : ''}, ${n.Failure} failed${n.Skipped ? `, ${n.Skipped} skipped` : ''}`)
    }
    if (s.jobs !== before.jobs) {
      for (const j of s.jobs) {
        const text = j.code !== undefined && before.jobs.some((b) => b.id === j.id && b.code === undefined) && jobEnd(j)
        if (text) say(text)
      }
    }
  }), [])
  return <div className="visually-hidden" data-outcomes="" aria-live="polite">{said.map((m) => <p key={m.id}>{m.text}</p>)}</div>
}
