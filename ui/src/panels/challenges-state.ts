// Which challenges were solved, and how much help was taken. The work itself is in their projects,
// or, for a script, kept here beside the progress.
import { create } from 'zustand'
import { call } from '../backend'
import { errText } from '../lib/format'
import { follow } from './btc-script'
import { adoptProject, build, editorHooks, get, leave, openFile, toast, type Project } from '../store'

interface About { id: string; title: string; topic: string; level: 1 | 2 | 3; brief: string; goal: string; hints: string[] }
export interface ScriptChallenge extends About {
  kind: 'script'
  /** The flawed locking script, as its author wrote it. */
  script: string
  situation: { height: number; age: number; value: number }
  keys: Record<string, string>
  secrets?: Record<string, { known?: boolean; note: string; length: number }>
}
export type Challenge = (About & { kind: 'contract' }) | ScriptChallenge
export interface Draft { witness: string; locktime: string; sequence: string; script?: string }
export const DEFAULTS: Draft = { witness: '', locktime: '0', sequence: '4294967293' }
export interface Exploited { ok: boolean; reason?: string | null; /** Why nodes would not pass on an exploit that works. */ policy?: string | null }
export interface Fixed {
  ok: boolean
  /** Why the contract cannot even be set up, or the script not be judged. */
  broken?: string | null
  works: { test: string; ok: boolean; reason?: string | null }[]
  attacks: { test: string; blocked: boolean; own: boolean }[]
}
export interface Solution { explanation: string; exploit?: string; attempt?: { witness: string; locktime: number; sequence: number }; sources: { path: string; text: string }[] }
/** When each half was first solved, in milliseconds, and the help taken. */
export interface Progress { exploit?: number; fix?: number; hints: number; shown?: boolean; draft?: Partial<Draft> }
type Failure = { message: string; detail?: string }

interface State {
  all: Challenge[] | null
  error: string | null
  progress: Record<string, Progress>
  selected: string | null
  /** The stage being checked. */
  checking: 'exploit' | 'fix' | null
  exploited: Record<string, Exploited | Failure>
  fixed: Record<string, Fixed | Failure>
  solutions: Record<string, Solution>
}
export const useChallenges = create<State>(() => ({ all: null, error: null, progress: {}, selected: null, checking: null, exploited: {}, fixed: {}, solutions: {} }))
const put = useChallenges.setState
const now = useChallenges.getState
export const progressOf = (p: State['progress'], id: string): Progress => p[id] ?? { hints: 0 }

export async function load() {
  if (now().all) return
  try {
    const [all, saved] = await Promise.all([call<Challenge[]>('challenge.list'), call<State['progress'] | null>('store.get', { key: 'challenges' })])
    put({ all, progress: saved ?? {}, error: null })
  } catch (e) {
    put({ error: errText(e) })
  }
}

// One after the other: every key press saves, and an older save must not land last.
let saving: Promise<unknown> = Promise.resolve()
export function note(id: string, p: Partial<Progress>) {
  put((s) => ({ progress: { ...s.progress, [id]: { ...progressOf(s.progress, id), ...p } } }))
  saving = saving.then(() => call('store.set', { key: 'challenges', value: now().progress })).catch((e) => toast('error', errText(e)))
}
export const draft = (id: string, d: Partial<Draft>) => note(id, { draft: { ...progressOf(now().progress, id).draft, ...d } })

const script = (id: string) => now().all?.find((c): c is ScriptChallenge => c.id === id && c.kind === 'script')

/** What a script challenge is asked with: the unlocking data, and for a fix the script. */
function answer(c: ScriptChallenge, fix: boolean) {
  const d = { ...DEFAULTS, ...progressOf(now().progress, c.id).draft }
  const number = (v: string) => Math.min(Number(v), 0xffff_ffff)
  return { attempt: { witness: d.witness, locktime: number(d.locktime), sequence: number(d.sequence) }, script: fix ? d.script ?? c.script : undefined }
}

export async function stepThrough(id: string, fix: boolean) {
  const c = script(id)
  if (c) await follow(await call('challenge.check', { id, stage: 'trace', ...answer(c, fix) }))
}

/** Where a challenge's project is, without opening it. */
export const isOpen = (root: string | undefined, id: string) => !!root && root.endsWith(`/challenges/${id}`)

export const openChallenge = (id: string) => leave('Open the challenge', async () => {
  await adoptProject(await call<Project>('challenge.open', { id }))
  openFile('test/Exploit.t.sol')
  await build()
})

/** What is typed but not saved would not be checked. */
async function saved(id: string) {
  if (isOpen(get().project?.root, id) && get().unsaved.length) await editorHooks.saveAll()
}

const failure = (e: unknown): Failure => ({ message: errText(e), detail: (e as { detail?: string }).detail })

export async function checkExploit(id: string) {
  if (now().checking) return
  put({ checking: 'exploit' })
  try {
    await saved(id)
    const c = script(id)
    const r = await call<Exploited>('challenge.check', { id, stage: 'exploit', ...(c && answer(c, false)) })
    put((s) => ({ exploited: { ...s.exploited, [id]: r } }))
    if (r.ok) note(id, { exploit: progressOf(now().progress, id).exploit ?? Date.now() })
  } catch (e) {
    put((s) => ({ exploited: { ...s.exploited, [id]: failure(e) } }))
  } finally {
    put({ checking: null })
  }
}

export async function checkFix(id: string) {
  if (now().checking) return
  put({ checking: 'fix' })
  try {
    await saved(id)
    const c = script(id)
    const r = await call<Fixed>('challenge.check', { id, stage: 'fix', ...(c && answer(c, true)) })
    put((s) => ({ fixed: { ...s.fixed, [id]: r } }))
    if (r.ok) note(id, { fix: progressOf(now().progress, id).fix ?? Date.now() })
  } catch (e) {
    put((s) => ({ fixed: { ...s.fixed, [id]: failure(e) } }))
  } finally {
    put({ checking: null })
  }
}

export async function showSolution(id: string) {
  const solution = await call<Solution>('challenge.solution', { id })
  put((s) => ({ solutions: { ...s.solutions, [id]: solution } }))
  note(id, { shown: true })
}

export const startOver = (id: string) => leave('Start the challenge over', async () => {
  await call('challenge.reset', { id })
  put((s) => {
    const { [id]: _e, ...exploited } = s.exploited, { [id]: _f, ...fixed } = s.fixed
    return { exploited, fixed }
  })
  if (script(id)) note(id, { draft: undefined })
  if (isOpen(get().project?.root, id)) {
    await adoptProject(await call<Project>('challenge.open', { id }))
    await build()
  }
  toast('info', 'The challenge is as it was at the start. What you had solved stays solved.')
})
