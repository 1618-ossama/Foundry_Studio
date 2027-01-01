import { useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react'
import { short } from '../lib/format'
import { ambiguous, FIXED } from '../lib/names'
import type { DecodedCall } from '../plugins/registry'
import { guard, useStore } from '../store'
import { Icon, type IconName } from './Icon'
import { useLabels, type Labels } from './labels'

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

type BtnProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  kind?: 'primary' | 'ghost' | 'danger'
  icon?: IconName
  small?: boolean
  /** Async handlers disable the button while pending; failures become toasts. */
  onClick?: () => unknown
}
export function Button({ kind, icon, small, onClick, children, className, disabled, ...rest }: BtnProps) {
  const [busy, setBusy] = useState(false)
  const click = async () => {
    const r = onClick?.()
    if (!(r instanceof Promise)) return
    setBusy(true)
    await guard(() => r)
    setBusy(false)
  }
  return (
    <button type="button" className={cx('btn', kind, small && 'small', !children && 'icon-only', className)} onClick={click} disabled={disabled || busy} aria-busy={busy} {...rest}>
      {busy ? <span className="spinner" /> : icon && <Icon name={icon} />}
      {children}
    </button>
  )
}

export function Field({ label, hint, error, children, inline }: { label: string; hint?: string; error?: string; children: ReactNode; inline?: boolean }) {
  return (
    <label className={cx('field', inline && 'inline')}>
      <span className="field-label">{label}</span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint && <span className="field-hint">{hint}</span>}
    </label>
  )
}
export const Input = ({ onValue, mono, ...p }: Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> & { onValue: (v: string) => void; mono?: boolean }) => (
  <input className={cx('input', mono && 'mono')} spellCheck={false} autoComplete="off" {...p} onChange={(e) => onValue(e.target.value)} />
)
export const Select = ({ onValue, options, ...p }: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange'> & { onValue: (v: string) => void; options: (string | { value: string; label: string })[] }) => (
  <select className="input" {...p} onChange={(e) => onValue(e.target.value)}>
    {options.map((o) => (typeof o === 'string' ? <option key={o}>{o}</option> : <option key={o.value} value={o.value}>{o.label}</option>))}
  </select>
)
export const Check = ({ checked, onValue, children }: { checked: boolean; onValue: (v: boolean) => void; children: ReactNode }) => (
  <label className="check"><input type="checkbox" checked={checked} onChange={(e) => onValue(e.target.checked)} /> {children}</label>
)
export const Slider = ({ value, min, max, step = 1, onValue, onCommit, ...p }: { value: number; min: number; max: number; step?: number; onValue: (v: number) => void; onCommit?: () => void; 'aria-label': string }) => (
  <input type="range" className="slider" {...{ value, min, max, step }} {...p} onChange={(e) => onValue(Number(e.target.value))} onPointerUp={onCommit} onKeyUp={onCommit} />
)

/** Segmented tab strip. */
export function Tabs<T extends string>({ value, onValue, tabs }: { value: T; onValue: (v: T) => void; tabs: { id: T; label: string; count?: number }[] }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={t.id === value} onClick={() => onValue(t.id)}>
          {t.label}{t.count !== undefined && <span className="count">{t.count}</span>}
        </button>
      ))}
    </div>
  )
}

export const Toolbar = ({ children }: { children: ReactNode }) => <div className="toolbar">{children}</div>
export const Spacer = () => <span className="spacer" />
export const Section = ({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) => (
  <section className="section"><header><h3>{title}</h3>{actions}</header>{children}</section>
)
export const Empty = ({ icon, title, children }: { icon?: IconName; title: string; children?: ReactNode }) => (
  <div className="empty">{icon && <Icon name={icon} size={28} />}<strong>{title}</strong>{children && <div>{children}</div>}</div>
)
export const Stat = ({ label, value, sub, title }: { label: string; value: ReactNode; sub?: ReactNode; title?: string }) => (
  <div className="stat" title={title}><span>{label}</span><strong>{value}</strong>{sub && <small>{sub}</small>}</div>
)
export const Stats = ({ children }: { children: ReactNode }) => <div className="stats">{children}</div>
export type Tone = 'good' | 'warning' | 'serious' | 'critical' | 'neutral' | 'info'
const TONE_ICON: Partial<Record<Tone, IconName>> = { good: 'check', warning: 'warning', serious: 'warning', critical: 'cross' }
/** Status chip: always icon + text, never colour alone. */
export const Badge = ({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) => (
  <span className={cx('badge', tone)}>{TONE_ICON[tone] && <Icon name={TONE_ICON[tone]!} size={12} />}{children}</span>
)
export const ErrorBox = ({ error, detail }: { error: string; detail?: string }) => (
  <div className="error-box" role="alert"><Icon name="cross" /><div>{error}{detail && detail !== error && <pre>{detail}</pre>}</div></div>
)
export const Note = ({ children, tone = 'info' }: { children: ReactNode; tone?: Tone }) => <div className={cx('note', tone)}>{children}</div>
export const KV = ({ rows }: { rows: [ReactNode, ReactNode][] }) => (
  <dl className="kv">{rows.map(([k, v], i) => <div key={i}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
)

const claimedBy = (plugin: string) => `Named by the plugin ${plugin}: its claim, not read from the chain.`

/** Beside whatever has its name from a plugin. */
export const PluginMark = ({ plugin }: { plugin: string }) => <span className="plugin-mark" title={claimedBy(plugin)}>plugin</span>

/**
 * The name of an address, followed by the address where another one goes by the same name. One that a plugin
 * claims never stands alone: it is marked, and the address follows.
 */
export function AddressName({ address, known, full }: { address: string; known?: Labels[string]; full?: boolean }) {
  const labels = useLabels()
  const shown = full ? address : short(address)
  if (!known) return <>{shown}</>
  if (!known.plugin) return <><b>{known.name}</b>{full ? address : ambiguous(labels, address) && <>{' '}<span className="name-address">{shown}</span></>}</>
  return <span className="plugin-named" title={`${address}\n${claimedBy(known.plugin)}`}><b>{known.name}</b><span className="plugin-mark">plugin</span>{shown}</span>
}

/** `Contract.function` where the contract is known. Otherwise the address, and a note on where the function's name is from. */
export function CalledName({ to, call, labels }: { to: string; call: DecodedCall; labels: Labels }) {
  if (!call.guess && !ambiguous(labels, to)) return <>{call.contract}.{call.name}</>
  return <span title={call.guess}><AddressName address={to} known={labels[to.toLowerCase()]} />.{call.name}</span>
}

/** Click copies. Addresses show their label when known. */
export function Hash({ value, full, label = true }: { value?: string | null; full?: boolean; label?: boolean }) {
  const labels = useLabels()
  const known = value && label ? labels[value.toLowerCase()] ?? FIXED[value.toLowerCase()] : undefined
  const [copied, setCopied] = useState(false)
  if (!value) return <span className="muted">—</span>
  const copy = (e: { stopPropagation(): void }) => {
    e.stopPropagation()
    void navigator.clipboard?.writeText(value)
    setCopied(true)
    setTimeout(() => setCopied(false), 900)
  }
  return (
    <button type="button" className="hash" title={`${value}${known?.plugin ? `\n${claimedBy(known.plugin)}` : ''}\nClick to copy`} onClick={copy}>
      {copied ? 'copied' : <AddressName address={value} known={known} full={full} />}
    </button>
  )
}

export function AccountSelect({ value, onValue, label = 'From' }: { value: string; onValue: (v: string) => void; label?: string }) {
  const accounts = useStore((s) => s.accounts)
  const labels = useStore((s) => s.labels)
  return (
    <Field label={label}>
      <Select value={value} onValue={onValue} options={accounts.map((a) => ({ value: a, label: `${labels[a.toLowerCase()]?.name ?? ''} ${short(a)}` }))} />
    </Field>
  )
}

// ---- dialogs ----

/** Where the focus was when a dialog opened, and the panel around that, in case the element goes. */
interface Origin { el: Element | null; panel: HTMLElement | null }
/** Open dialogs, the one opened last at the end. Only the last one on screen hears Tab and Escape. */
const dialogs: { el: HTMLElement; close: () => void }[] = []
/** Kept when a dialog is gone, for what was opened from inside it. */
const origins = new WeakMap<Element, Origin>()
/**
 * A button that works for a while loses the focus, or its place, before its dialog opens. So each
 * element is noted, with its panel, when it gets the focus.
 */
let lastFocused: Origin = { el: null, panel: null }
const originOf = (el: Element): Origin => ({ el, panel: el.closest<HTMLElement>('.panel') })

const tabbables = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>('input, select, textarea, button, a[href], summary, [tabindex]')]
    .filter((x) => x.tabIndex >= 0 && !x.matches(':disabled') && x.getClientRects().length)
/** A dialog of a panel stays open, unseen, when another workspace is shown. */
const onScreen = (el: HTMLElement) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'

const topDialog = () => dialogs.findLast((d) => onScreen(d.el))
export const dialogOpen = () => !!topDialog()
/** For what opens by itself: whoever is in a dialog stays there, and `el` gets the focus when that closes. */
export function focusAfterDialog(el: HTMLElement) {
  const top = topDialog()
  if (top) origins.set(top.el, originOf(el))
  else el.focus({ preventScroll: true })
}

function dialogKey(e: KeyboardEvent) {
  const top = topDialog()
  if (!top || e.defaultPrevented || e.isComposing) return
  if (e.key === 'Escape') {
    e.preventDefault()
    top.close()
  } else if (e.key === 'Tab') {
    const all = tabbables(top.el)
    const at = document.activeElement
    const onward = e.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING
    if (at && top.el.contains(at) && all.some((x) => at.compareDocumentPosition(x) & onward)) return
    e.preventDefault()
    ;(all.at(e.shiftKey ? -1 : 0) ?? top.el).focus()
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', dialogKey)
  window.addEventListener('focusin', (e) => (lastFocused = originOf(e.target as Element)))
}

/** Puts the focus back where it was before `dialog` opened, unless something else has taken it. */
function giveBack(dialog: Element) {
  const at = document.activeElement
  if (at && at !== document.body && !dialog.contains(at)) return
  let { el, panel } = origins.get(dialog)!
  // It may have been in a dialog that is gone too.
  for (let d; el && !el.isConnected && (d = el.closest('[role="dialog"]')) && origins.has(d); ) ({ el, panel } = origins.get(d)!)
  ;(el as HTMLElement | null)?.focus()
  if (!panel?.isConnected) return
  if (document.activeElement !== el) focusPanel(panel)
  else watch(el!, panel)
}
function focusPanel(panel: HTMLElement) {
  panel.tabIndex = -1
  panel.focus()
}
/** What the dialog did may remove the element only a moment later, such as the row of a deleted file. */
function watch(el: Element, panel: HTMLElement) {
  const seen = new MutationObserver(() => {
    if (el.isConnected) return
    stop()
    if (!document.activeElement || document.activeElement === document.body) focusPanel(panel)
  })
  // Once the user has moved on, it is theirs.
  const stop = () => {
    seen.disconnect()
    window.removeEventListener('focusin', stop)
    window.removeEventListener('pointerdown', stop, true)
  }
  seen.observe(panel, { childList: true, subtree: true })
  window.addEventListener('focusin', stop)
  window.addEventListener('pointerdown', stop, true)
}

/**
 * What makes an element a dialog for the keyboard: it takes the focus, keeps it, closes on Escape and
 * gives the focus back. `leave` gives it back early, before an action that moves on.
 */
export function useDialog(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  // Read while rendering: `autoFocus` inside the dialog takes the focus before any effect runs.
  const [origin] = useState(() => (document.activeElement && document.activeElement !== document.body ? originOf(document.activeElement) : lastFocused))
  useLayoutEffect(() => {
    const el = ref.current!
    const entry = { el, close: () => close.current() }
    origins.set(el, origin)
    dialogs.push(entry)
    if (!el.contains(document.activeElement)) {
      const all = tabbables(el)
      ;(all.find((x) => !x.matches('.modal > header *')) ?? all[0] ?? el).focus()
    }
    return () => {
      dialogs.splice(dialogs.indexOf(entry), 1)
      // Once it is off the page.
      queueMicrotask(() => giveBack(el))
    }
  }, [origin])
  return { ref, leave: () => giveBack(ref.current!) }
}

export function Modal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const { ref } = useDialog(onClose)
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); onClose() } }}>
      <div className="modal" ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}>
        <header><h2>{title}</h2><Button kind="ghost" icon="cross" aria-label="Close" onClick={onClose} /></header>
        <div className="modal-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  )
}

/** Two panes with a divider, dragged or moved by the arrow keys. `size` is the first pane's initial share in percent. */
export function Split({ children, size = 50, vertical }: { children: [ReactNode, ReactNode]; size?: number; vertical?: boolean }) {
  const [pct, setPct] = useState(size)
  const resize = (to: number) => setPct(Math.min(88, Math.max(12, to)))
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.parentElement!.getBoundingClientRect()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const move = (m: PointerEvent) => resize(vertical ? ((m.clientY - box.top) / box.height) * 100 : ((m.clientX - box.left) / box.width) * 100)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', () => el.removeEventListener('pointermove', move), { once: true })
  }
  const keys = (e: React.KeyboardEvent) => {
    const to = { [vertical ? 'ArrowUp' : 'ArrowLeft']: pct - 4, [vertical ? 'ArrowDown' : 'ArrowRight']: pct + 4, Home: 12, End: 88 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    resize(to)
  }
  return (
    <div className={cx('split', vertical && 'vertical')}>
      <div style={{ flexBasis: `${pct}%` }}>{children[0]}</div>
      <div className="divider" role="separator" tabIndex={0} aria-label="Resize panes" aria-orientation={vertical ? 'horizontal' : 'vertical'} aria-valuemin={12} aria-valuemax={88} aria-valuenow={Math.round(pct)} onPointerDown={drag} onKeyDown={keys} />
      <div style={{ flexBasis: `${100 - pct}%` }}>{children[1]}</div>
    </div>
  )
}

/** Standard "you need a node" placeholder. */
export function NeedsNode({ why, onStart }: { why: string; onStart: () => Promise<unknown> }) {
  return <Empty icon="node" title="No node running"><p>{why}</p><Button kind="primary" icon="play" onClick={onStart}>Start Anvil</Button></Empty>
}
