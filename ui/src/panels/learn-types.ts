/** Lessons are plain JSON so plugins can contribute them (docs/plugins.md). */
export interface Lesson { id: string; title: string; topic: string; summary: string; steps: Step[] }
export interface Step { title: string; text: string; widget?: Widget; check?: Check }
/** A prediction verified against a value the widget produced by running for real. */
export interface Check { question: string; key: string; hint?: string }

export interface Action {
  /** Deploys a lab or project contract under the name `as`. */
  deploy?: string
  as?: string
  /** Name of a deployed contract to call, or to send plain ether to. */
  on?: string
  fn?: string
  args?: string[]
  value?: string
  /** Index into the node's unlocked accounts. */
  from?: number
}
export interface Call { title: string; on: string; fn: string; args?: string[]; value?: string; from?: number }
export interface Watch {
  label: string
  on: string
  slot?: string
  mapping?: { slot: string; key: string }
  array?: { slot: string; index: string }
  view?: string
  args?: string[]
  balance?: boolean
  unit?: 'wad' | 'address'
}

export type Widget =
  | { kind: 'program'; asm: string; calldata?: string; value?: string }
  | { kind: 'contract'; setup: Action[]; calls: Call[]; watch?: Watch[] }
  | { kind: 'compare'; contracts: string[]; length: number }
  | { kind: 'abi'; signature: string; args: string[] }
  | { kind: 'cast'; commands: Command[] }
  | { kind: 'forge'; sample: string; requires: string; commands: Command[] }
  | { kind: 'lifecycle' }
  | { kind: 'consensus' }
  | { kind: 'lab'; lab: LabName; view: string; values?: Record<string, string>; /** Shown only while Anvil runs. */ anvil?: boolean }
  | { kind: 'foundation'; view: FoundationView; values?: Record<string, string> }
export const LAB_NAMES = ['bitcoin', 'ethereum', 'accounts'] as const
export type LabName = (typeof LAB_NAMES)[number]
export const FOUNDATION_VIEWS = ['hash', 'search', 'keys', 'signature', 'nonce', 'seed', 'derive', 'leak', 'merkle', 'twins', 'header', 'chain'] as const
export type FoundationView = (typeof FOUNDATION_VIEWS)[number]
export interface Command { title: string; args: string[] }

export type Results = Record<string, string>
export interface WidgetProps<K extends Widget['kind']> { widget: Extract<Widget, { kind: K }>; onResult: (r: Results) => void }

type Rec = Record<string, unknown>
const isRec = (x: unknown): x is Rec => !!x && typeof x === 'object' && !Array.isArray(x)

/** Invisible or direction-changing characters, which could reorder or hide what surrounds a text. */
const HIDDEN = /[^\P{Cc}\n\r\t]|[\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u
function hidden(v: unknown, at: string): string | undefined {
  if (typeof v === 'string') return HIDDEN.test(v) ? at : undefined
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
    const found = hidden(x, Array.isArray(v) ? `${at}[${k}]` : `${at}.${k}`)
    if (found) return found
  }
}

/** Returns the lesson, or throws saying which field is wrong. */
export function validateLesson(x: unknown): Lesson {
  const fail = (m: string): never => {
    throw new Error(m)
  }
  const sly = hidden(x, 'lesson')
  if (sly) fail(`${sly} holds invisible or direction-changing characters`)
  const obj = (v: unknown, at: string): Rec => (isRec(v) ? v : fail(`${at} must be an object`))
  const str = (o: Rec, k: string, at: string) => void (typeof o[k] === 'string' && o[k] !== '' || fail(`${at}.${k} must be a non-empty string`))
  const opt = (o: Rec, k: string, type: 'string' | 'number' | 'boolean', at: string) => void (o[k] === undefined || typeof o[k] === type || fail(`${at}.${k} must be a ${type}`))
  const strings = (v: unknown, at: string, optional = false) => void ((optional && v === undefined) || (Array.isArray(v) && v.every((s) => typeof s === 'string')) || fail(`${at} must be an array of strings`))
  const list = (v: unknown, at: string, f: (o: Rec, at: string) => void, min = 1) => {
    if (!Array.isArray(v) || v.length < min) fail(`${at} must be a list with at least ${min} item(s)`)
    ;(v as unknown[]).forEach((item, i) => f(obj(item, `${at}[${i}]`), `${at}[${i}]`))
  }
  const call = (o: Rec, at: string) => {
    opt(o, 'value', 'string', at)
    opt(o, 'from', 'number', at)
    strings(o.args, `${at}.args`, true)
  }
  const command = (o: Rec, at: string) => {
    str(o, 'title', at)
    strings(o.args, `${at}.args`)
  }
  const widget = (w: Rec, at: string) => {
    switch (w.kind) {
      case 'program':
        str(w, 'asm', at)
        opt(w, 'calldata', 'string', at)
        opt(w, 'value', 'string', at)
        break
      case 'contract':
        list(w.setup, `${at}.setup`, (o, a) => {
          if (o.deploy !== undefined) { str(o, 'deploy', a); str(o, 'as', a) } else str(o, 'on', a)
          opt(o, 'fn', 'string', a)
          call(o, a)
        })
        list(w.calls, `${at}.calls`, (o, a) => {
          str(o, 'title', a); str(o, 'on', a); str(o, 'fn', a)
          call(o, a)
        })
        if (w.watch !== undefined) list(w.watch, `${at}.watch`, (o, a) => {
          str(o, 'label', a); str(o, 'on', a)
          opt(o, 'slot', 'string', a); opt(o, 'view', 'string', a); opt(o, 'balance', 'boolean', a)
          strings(o.args, `${a}.args`, true)
          for (const [k, second] of [['mapping', 'key'], ['array', 'index']] as const) {
            if (o[k] === undefined) continue
            const m = obj(o[k], `${a}.${k}`)
            str(m, 'slot', `${a}.${k}`); str(m, second, `${a}.${k}`)
          }
          if (o.slot === undefined && o.view === undefined && !o.balance && !o.mapping && !o.array) fail(`${a} needs slot, mapping, array, view or balance`)
        }, 0)
        break
      case 'compare':
        strings(w.contracts, `${at}.contracts`)
        if ((w.contracts as string[]).length < 2) fail(`${at}.contracts needs at least two names`)
        if (typeof w.length !== 'number') fail(`${at}.length must be a number`)
        break
      case 'abi':
        str(w, 'signature', at)
        strings(w.args, `${at}.args`)
        break
      case 'cast':
        list(w.commands, `${at}.commands`, command)
        break
      case 'forge':
        str(w, 'sample', at)
        // It becomes part of a path, and what is found there gets built.
        if (!/^[a-z0-9-]+$/.test(String(w.sample))) fail(`${at}.sample must be the name of a built-in sample`)
        str(w, 'requires', at)
        list(w.commands, `${at}.commands`, command)
        break
      case 'lab':
        if (!LAB_NAMES.includes(w.lab as LabName)) fail(`${at}.lab must be one of ${LAB_NAMES.join(', ')}`)
        str(w, 'view', at)
        opt(w, 'anvil', 'boolean', at)
        if (w.values !== undefined) for (const k of Object.keys(obj(w.values, `${at}.values`))) str(w.values as Rec, k, `${at}.values`)
        break
      case 'foundation':
        if (!FOUNDATION_VIEWS.includes(w.view as FoundationView)) fail(`${at}.view must be one of ${FOUNDATION_VIEWS.join(', ')}`)
        if (w.values !== undefined) for (const k of Object.keys(obj(w.values, `${at}.values`))) str(w.values as Rec, k, `${at}.values`)
        break
      case 'lifecycle':
      case 'consensus':
        break
      default:
        fail(`${at}.kind "${String(w.kind)}" is not a known widget`)
    }
  }
  const lesson = obj(x, 'lesson')
  for (const k of ['id', 'title', 'topic', 'summary']) str(lesson, k, 'lesson')
  list(lesson.steps, 'lesson.steps', (s, at) => {
    str(s, 'title', at)
    str(s, 'text', at)
    if (s.widget !== undefined) widget(obj(s.widget, `${at}.widget`), `${at}.widget`)
    if (s.check !== undefined) {
      const c = obj(s.check, `${at}.check`)
      str(c, 'question', `${at}.check`)
      str(c, 'key', `${at}.check`)
      opt(c, 'hint', 'string', `${at}.check`)
    }
  })
  return lesson as unknown as Lesson
}
