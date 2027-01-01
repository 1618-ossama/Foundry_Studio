// Session state of the Tests panel: survives the panel being closed or re-docked.
import { create } from 'zustand'
import { call } from '../backend'
import { errText } from '../lib/format'
import { forgeRules } from '../lib/upgrades'
import { build, get, loadContracts, openPanel, set, useStore, type Job, type TestRun } from '../store'
import { allTests, escapeGlob, escapeRegex, gasOf, parseResult, slim, testedNothing, toShow, type Status, type Test } from './tests-model'

export const FIELDS = [
  { key: 'matchPath', label: 'Path glob', placeholder: 'test/Vault*' },
  { key: 'fuzzRuns', label: 'Fuzz runs', placeholder: 'foundry.toml', int: 4294967295 },
  { key: 'fuzzSeed', label: 'Fuzz seed', placeholder: 'random' },
  { key: 'invariantRuns', label: 'Invariant runs', placeholder: 'foundry.toml', int: 4294967295 },
  { key: 'invariantDepth', label: 'Invariant depth', placeholder: 'foundry.toml', int: 4294967295 },
  { key: 'optimizerRuns', label: 'Optimizer runs', placeholder: 'foundry.toml', int: 4294967295 },
  { key: 'evmVersion', label: 'EVM version', placeholder: 'foundry.toml' },
  { key: 'forkUrl', label: 'Fork URL', placeholder: 'https://…' },
  { key: 'forkBlock', label: 'Fork block', placeholder: 'latest', int: Number.MAX_SAFE_INTEGER },
] as const
export type FieldKey = (typeof FIELDS)[number]['key']
export type Form = Record<FieldKey | 'matchTest' | 'matchContract', string> & { viaIr: boolean }
const EMPTY: Form = { matchTest: '', matchContract: '', matchPath: '', fuzzRuns: '', fuzzSeed: '', invariantRuns: '', invariantDepth: '', optimizerRuns: '', evmVersion: '', forkUrl: '', forkBlock: '', viaIr: false }

export function fieldError(key: FieldKey, value: string): string | undefined {
  const f = FIELDS.find((x) => x.key === key)!
  const v = value.trim()
  if (!v) return
  if ('int' in f && !(/^\d+$/.test(v) && Number(v) <= f.int)) return 'Whole number'
  if (key === 'fuzzSeed' && !/^(0x[0-9a-f]{1,64}|\d+)$/i.test(v)) return 'Number or 0x hex'
}

export interface SweepRow { seed: string; status: Status; /** It passed without a call that succeeded. */ nothing: boolean; runs?: number; mean?: number; median?: number; calls?: number; reverts?: number; reason?: string; ms: number }
export interface Sweep { target: Test; total: number; rows: SweepRow[]; running: boolean; error?: string }

export interface Survivor { file: string; line: number; column: number; original: string; mutant: string }
export interface MutationResult {
  summary: { total: number; killed: number; survived: number; invalid: number; skipped: number; timed_out: number; mutation_score: number; duration_secs: number }
  survivors: Survivor[]
  /** Missing if forge's own records could not be read. */
  lines: { file: string; line: number; caught: number; survived: number }[] | null
}
export interface Mutation { file: string; running: boolean; result?: MutationResult; /** As it was when the run started. */ source?: string; filtered?: boolean; /** Compiled with Solar. */ solar?: boolean; /** The result is only about what has changed since this version. */ since?: string; error?: { message: string; detail?: string } }

export interface Solver { name: string; path: string; version: string }
export interface SymbolicForm { solver: string; timeout: string; maxPaths: string; loopBound: string; /** Calls per invariant sequence. */ invariantDepth: string }
export interface SymbolicRun { running: boolean; label: string; /** The solver that ran. */ solver: string; result?: Record<string, any>; error?: { message: string; detail?: string } }

export type View = 'results' | 'corpus' | 'symbolic' | 'mutation' | 'fuzzers' | 'campaign' | 'history'

interface State {
  root: string | null
  view: View
  form: Form
  running: string | null
  stopping: boolean
  error: { message: string; detail?: string; compile: boolean } | null
  selected: string | null
  sweep: Sweep | null
  mutation: Mutation | null
  /** The file that another panel asks to mutate. */
  toMutate: string | null
  /** Compile mutants with Solar. */
  solar: boolean
  symbolic: SymbolicRun | null
  symbolicForm: SymbolicForm
  /** A campaign with a corpus, or Medusa or Echidna, is running; their own state is elsewhere. */
  campaigning: boolean
}
export const useTests = create<State>(() => ({ root: null, view: 'results', form: EMPTY, running: null, stopping: false, error: null, selected: null, sweep: null, mutation: null, toMutate: null, solar: false, symbolic: null, symbolicForm: { solver: '', timeout: '', maxPaths: '', loopBound: '', invariantDepth: '' }, campaigning: false }))
const put = useTests.setState
/** Something of this panel is running. Only one thing does at a time. */
export const isBusy = (s: State) => !!s.running || !!s.sweep?.running || !!s.mutation?.running || !!s.symbolic?.running || s.campaigning

export const resetFor = (root: string | null) => {
  if (useTests.getState().root !== root) put({ root, form: { ...useTests.getState().form, matchTest: '', matchContract: '', matchPath: '' }, running: null, error: null, selected: null, sweep: null, mutation: null, toMutate: null, symbolic: null })
}

/** The `forge.test` options of the current form, leaving out blanks. */
export function formOpts(form: Form): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(form)) {
    if (k === 'viaIr') {
      if (v) out.viaIr = true
      continue
    }
    const text = String(v).trim()
    if (!text) continue
    const f = FIELDS.find((x) => x.key === k)
    if (k === 'evmVersion') Object.assign(out, forgeRules(text))
    else out[k] = f && 'int' in f ? Number(text) : text
  }
  return out
}

const randomSeed = () => `0x${[...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('')}`

/** Forge jobs started by this panel that have not exited. */
export const testJob = () => get().jobs.findLast((j) => j.tool === 'forge' && j.code === undefined && j.args.includes('test') && j.args.some((a) => /^-v+$/.test(a)))

export async function cancel() {
  put({ stopping: true })
  const job = testJob()
  if (job) await call('job.cancel', { id: job.id })
}

const forgeTest = (opts: Record<string, unknown>) => call<Record<string, any>>('forge.test', opts)

/** Runs the tests and appends the result to the session history. */
export async function run(label: string, overrides: Record<string, unknown> = {}) {
  if (useTests.getState().running || useTests.getState().sweep?.running || useTests.getState().campaigning) return
  const root = get().project?.root
  const opts: Record<string, unknown> = { ...formOpts(useTests.getState().form), ...overrides }
  // Forge picks a random seed itself; choosing it here makes every run reproducible.
  opts.fuzzSeed ??= randomSeed()
  for (const k in opts) if (opts[k] === undefined) delete opts[k]
  put({ running: label, stopping: false, error: null })
  const started = performance.now()
  const rules = opts.forkUrl ? call<TestRun['rules'] | null>('fork.rules', opts).catch(() => null) : undefined
  try {
    const traces = Date.now(), result = await forgeTest({ ...opts, traces })
    if (get().project?.root !== root) return
    // The run may have compiled new code. Results of other compiler settings are not the project's build.
    if (!opts.evmVersion && !opts.optimizerRuns && !opts.viaIr) await loadContracts()
    const entry: TestRun = { at: Date.now(), label, opts, ms: Math.round(performance.now() - started), result, traces }
    const last = get().runs.at(-1), before = last && allTests(parseResult(last.result))
    set((s) => ({ runs: [...s.runs.slice(-29).map((r) => ({ ...r, result: slim(r.result) })), entry] }))
    // Its answer may come later, and is not waited for.
    void rules?.then((older) => older && set((s) => ({ runs: s.runs.map((r) => (r.at === entry.at ? { ...r, rules: older } : r)) })))
    const tests = allTests(parseResult(result))
    put({ selected: toShow(tests, useTests.getState().selected, before)?.id ?? null })
    // What was wrong with the last build may be mended.
    if (['errors', 'failed'].includes(get().lastBuild.state)) void build(false, true)
  } catch (e) {
    if (get().project?.root !== root || useTests.getState().stopping) return
    const message = errText(e), detail = (e as { detail?: string }).detail
    const compile = /compil|Error \(\d+\)/i.test(`${message}\n${detail}`)
    put({ error: { message, detail, compile } })
    // Fills the Problems panel with located diagnostics.
    if (compile) await build()
  } finally {
    if (get().project?.root === root) put({ running: null, stopping: false })
  }
}

/** Runs the tests of one file, or those of it that `only` selects, under the conditions of the form but without its filters, and shows them. */
export async function runFile(path: string, only: { matchContract?: string; matchTest?: string } = {}, label = path.slice(path.lastIndexOf('/') + 1)) {
  const { form } = useTests.getState()
  openPanel('tests')
  put({ view: 'results' })
  const wrong = FIELDS.find((f) => f.key !== 'matchPath' && fieldError(f.key, form[f.key]))
  if (wrong) throw new Error(`No test was run: “${wrong.label}” under Conditions is not valid.`)
  await run(label, { matchTest: undefined, matchContract: undefined, ...only, matchPath: escapeGlob(path) })
}

/** The options that select tests or change what they run on, without the compiler's: mutants have their own. */
export function testOpts(form: Form) {
  const { optimizerRuns: _o, viaIr: _v, ...rest } = formOpts(form)
  return rest
}

export async function mutate(file: string, solar = false) {
  const root = get().project?.root
  const opts = testOpts(useTests.getState().form)
  const finish = (m: Partial<Mutation>) => get().project?.root === root && put((s) => ({ mutation: s.mutation && { ...s.mutation, ...m, running: false }, stopping: false }))
  put({ mutation: { file, running: true, solar, filtered: ['matchTest', 'matchContract', 'matchPath'].some((k) => k in opts) }, stopping: false })
  try {
    const source = await call<string>('project.read', { path: file })
    finish({ source, result: await call<MutationResult>('forge.mutate', { ...opts, files: [file], solar }) })
  } catch (e) {
    finish(useTests.getState().stopping ? {} : { error: { message: errText(e), detail: (e as { detail?: string }).detail } })
  }
}
/**
 * Cancels a job, also one that has yet to appear: some runs first ask forge for its configuration.
 * `wanted` says whether there is still something to cancel.
 */
export async function cancelJob(match: (j: Job) => boolean, wanted: () => boolean) {
  const find = () => get().jobs.findLast((j) => j.code === undefined && match(j))
  while (!find() && wanted()) await new Promise((r) => setTimeout(r, 50))
  const job = find()
  if (job) await call('job.cancel', { id: job.id })
}

/** Stops the forge job that was started with `flag`. */
export const cancelAnalysis = async (flag: '--mutate' | '--symbolic') => {
  put({ stopping: true })
  const s = useTests.getState
  await cancelJob((j) => j.tool === 'forge' && j.args.includes(flag), () => !!(flag === '--mutate' ? s().mutation : s().symbolic)?.running)
}

export async function prove(label: string, solver: string, filter: Record<string, unknown>) {
  const root = get().project?.root
  const { form, symbolicForm: f } = useTests.getState()
  const finish = (m: Partial<SymbolicRun>) => get().project?.root === root && put((s) => ({ symbolic: s.symbolic && { ...s.symbolic, ...m, running: false }, stopping: false }))
  put({ symbolic: { running: true, label, solver }, stopping: false })
  const number = (v: string) => (v.trim() ? Number(v) : undefined)
  try {
    const result = await call<Record<string, any>>('forge.symbolic', { ...formOpts(form), ...filter, solver, timeout: number(f.timeout), maxPaths: number(f.maxPaths), loopBound: number(f.loopBound), invariantSymbolicDepth: number(f.invariantDepth) })
    finish({ result })
  } catch (e) {
    finish(useTests.getState().stopping ? {} : { error: { message: errText(e), detail: (e as { detail?: string }).detail } })
  }
}

export async function sweep(target: Test, total: number) {
  const s = useTests.getState()
  if (s.running || s.sweep?.running || s.campaigning) return
  const root = get().project?.root
  const base = { ...formOpts(s.form), matchPath: target.path, matchContract: `^${escapeRegex(target.contract)}$`, matchTest: `^${escapeRegex(target.fn)}\\(` }
  put({ sweep: { target, total, rows: [], running: true }, stopping: false })
  const current = () => get().project?.root === root
  const patch = (p: Partial<Sweep>) => current() && put((st) => ({ sweep: st.sweep && { ...st.sweep, ...p } }))
  try {
    for (let i = 0; i < total && current() && !useTests.getState().stopping; i++) {
      const seed = randomSeed()
      const started = performance.now()
      const found = allTests(parseResult(await forgeTest({ ...base, fuzzSeed: seed })))
      const t = found.find((x) => x.name === target.name) ?? found.find((x) => x.status === 'Failure')
      if (!t) throw new Error(`Forge ran no test called ${target.name}. Run all tests again to refresh the list.`)
      const row: SweepRow = { seed, status: t.status, nothing: testedNothing(t), runs: t.runs, mean: gasOf(t), median: t.kind === 'fuzz' && t.runs ? t.median : undefined, calls: t.calls, reverts: t.reverts, reason: t.reason, ms: performance.now() - started }
      patch({ rows: [...useTests.getState().sweep!.rows, row] })
    }
  } catch (e) {
    if (!useTests.getState().stopping) patch({ error: errText(e) })
  } finally {
    patch({ running: false })
    if (current()) put({ stopping: false })
  }
}

useStore.subscribe((s, prev) => {
  if (s.project?.root !== prev.project?.root) resetFor(s.project?.root ?? null)
})
