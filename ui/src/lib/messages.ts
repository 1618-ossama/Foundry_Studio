// What the app tells the user in passing: what is on screen now, and the last ones to read again.

/** `note`: nothing went wrong and nothing was done, such as after the user's own no. */
export type MessageKind = 'error' | 'info' | 'note'
export interface Message { id: number; at: number; kind: MessageKind; text: string; detail?: string; /** In a row. */ times: number }
export interface Toast extends Message {
  action?: { label: string; run: () => void }
  /** A newer one about the same thing takes its place. */
  topic?: string
}

/** How many are on screen at once. */
export const VISIBLE = 4
const KEPT = 50

const same = (a: Message, b: Message) => a.kind === b.kind && a.text === b.text && a.detail === b.detail

/**
 * An error waits until it is dismissed, so one that happens again is counted instead of shown twice, and
 * keeps its `id`: it may be open. Anything else that no longer fits on screen is only in `messages`.
 */
export function add(s: { toasts: Toast[]; messages: Message[] }, t: Omit<Toast, 'times'>): { toasts: Toast[]; messages: Message[] } {
  const once = { ...t, times: 1 }
  const shown = s.toasts.find((x) => same(x, once))
  const toasts = [
    ...s.toasts.filter((x) => x !== shown && !(t.topic && x.topic === t.topic)),
    shown ? { ...once, id: shown.id, times: shown.times + 1 } : once,
  ]
  const { action: _a, topic: _t, ...message } = once
  const last = s.messages.at(-1)
  return {
    toasts: toasts.filter((x, i) => x.kind === 'error' || i >= toasts.length - VISIBLE),
    messages: last && same(last, message) ? [...s.messages.slice(0, -1), { ...message, id: last.id, times: last.times + 1 }] : [...s.messages, message].slice(-KEPT),
  }
}
