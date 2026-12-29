// Session state of campaigns: a running one goes on while the panel is closed.
import { create } from 'zustand'
import { call } from '../backend'
import { errText } from '../lib/format'
import { get, loadContracts, useStore } from '../store'
import { filters, type Entry, type Target } from './tests-campaigns-model'
import { cancelJob, formOpts, useTests } from './tests-state'

export interface CampaignForm { target: string; seconds: string; runs: string; workers: string; corpus: boolean }
export interface CampaignRun {
  target: Target
  running: boolean
  stopping: boolean
  /** Unix seconds. */
  started: number
  /** Jobs newer than this one are the campaign's. */
  after: number
  seconds: number
  corpus: boolean
  stopped?: boolean
  result?: Record<string, any>
  opts: Record<string, unknown>
  /** The lines of the finished job: the store only keeps the last few jobs. */
  lines?: { line: string }[]
  error?: { message: string; detail?: string }
}
export interface Corpus { dir: string; configured: boolean; total: number; entries: Entry[]; saved: string[] }
export type Replayed = { status: string; reason?: string | null }

interface State {
  root: string | null
  form: CampaignForm
  run: CampaignRun | null
  corpus: { id: string; loading: boolean; data?: Corpus; error?: { message: string; detail?: string } } | null
  /** By entry path. */
  replays: Record<string, Replayed>
  minimised: Record<string, Entry>
}
const fresh = { run: null, corpus: null, replays: {}, minimised: {} }
export const useCampaigns = create<State>(() => ({ root: null, form: { target: '', seconds: '30', runs: '', workers: '1', corpus: true }, ...fresh }))
const put = useCampaigns.setState

export const resetFor = (root: string | null) => {
  if (useCampaigns.getState().root === root) return
  // Nobody could see or stop it any more, and it would keep every other test from starting.
  const { run } = useCampaigns.getState()
  if (run?.running) void cancelJob(campaignJob(run.after), () => useTests.getState().campaigning)
  put({ root, ...fresh })
}
useStore.subscribe((s, prev) => {
  if (s.project?.root !== prev.project?.root) resetFor(s.project?.root ?? null)
})

export const campaignJob = (after: number) => (j: { id: number; set?: string[] }) => j.id > after && !!j.set?.includes('STUDIO_CAMPAIGN')

const failure = (e: unknown) => ({ message: errText(e), detail: (e as { detail?: string }).detail })
/** The form's conditions for a campaign: the ones it sets itself are left to it. */
const conditions = () => {
  const { fuzzRuns: _f, invariantRuns: _i, matchTest: _t, matchContract: _c, matchPath: _p, ...rest } = formOpts(useTests.getState().form)
  return rest
}
const about = (t: Target) => ({ kind: t.kind, contract: t.contract, test: t.fn })
export const request = (t: Target) => ({ ...conditions(), ...filters(t), ...about(t) })

export async function loadCorpus(t: Target) {
  const root = get().project?.root
  const current = () => get().project?.root === root && useCampaigns.getState().corpus?.id === t.id
  put((s) => ({ corpus: { id: t.id, loading: true, data: s.corpus?.id === t.id ? s.corpus.data : undefined } }))
  try {
    const data = await call<Corpus>('campaign.corpus', about(t))
    if (current()) put({ corpus: { id: t.id, loading: false, data } })
  } catch (e) {
    if (current()) put({ corpus: { id: t.id, loading: false, error: failure(e) } })
  }
}

export async function startCampaign(t: Target) {
  const tests = useTests.getState()
  if (tests.running || tests.sweep?.running || tests.mutation?.running || tests.symbolic?.running || tests.campaigning) return
  const root = get().project?.root
  const f = useCampaigns.getState().form
  const opts = request(t)
  const known = useCampaigns.getState().corpus
  const corpus = f.corpus || (known?.id === t.id && !!known.data?.configured)
  const run: CampaignRun = {
    target: t, running: true, stopping: false, started: Date.now() / 1000, after: get().jobs.at(-1)?.id ?? 0, seconds: Number(f.seconds), corpus, opts,
  }
  put({ run, replays: {}, minimised: {} })
  useTests.setState({ campaigning: true })
  const finish = (m: Partial<CampaignRun>) => {
    const lines = get().jobs.findLast(campaignJob(run.after))?.lines
    if (get().project?.root === root) put((s) => ({ run: s.run && { ...s.run, ...m, lines, running: false, stopping: false } }))
  }
  try {
    const result = await call<Record<string, any>>('campaign.run', { ...opts, seconds: run.seconds, runs: f.runs.trim() ? Number(f.runs) : undefined, workers: Number(f.workers), corpus })
    finish({ result })
    // Results of other compiler settings are not the project's build.
    if (get().project?.root === root && !['evmVersion', 'optimizerRuns', 'viaIr'].some((k) => k in opts)) await loadContracts()
  } catch (e) {
    finish(useCampaigns.getState().run?.stopping ? { stopped: true } : { error: failure(e) })
  } finally {
    useTests.setState({ campaigning: false })
    if (get().project?.root === root) await loadCorpus(t)
  }
}

export async function stopCampaign() {
  const run = useCampaigns.getState().run
  if (!run?.running) return
  put({ run: { ...run, stopping: true } })
  await cancelJob(campaignJob(run.after), () => useTests.getState().campaigning)
}

/** These throw, for the button that asked to report it. */
export async function replayEntry(t: Target, path: string) {
  const r = await call<Replayed>('campaign.replay', { ...request(t), entry: path })
  put((s) => ({ replays: { ...s.replays, [path]: r } }))
}
export async function minimiseEntry(t: Target, path: string) {
  const entry = await call<Entry>('campaign.tmin', { ...request(t), entry: path })
  put((s) => ({ minimised: { ...s.minimised, [path]: entry } }))
}
export async function minimiseCorpus(t: Target) {
  const r = await call<{ before: number; after: number }>('campaign.cmin', request(t))
  await loadCorpus(t)
  return r
}
export async function clearCorpus(t: Target) {
  await call('campaign.clear', about(t))
  put({ replays: {}, minimised: {} })
  await loadCorpus(t)
}
export const forgetFailures = (t: Pick<Target, 'kind' | 'contract' | 'fn'>) => call('campaign.forget', { kind: t.kind, contract: t.contract, test: t.fn })
