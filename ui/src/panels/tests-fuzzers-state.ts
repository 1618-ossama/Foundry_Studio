// Session state of Medusa and Echidna runs: one goes on while the panel is closed.
import { create } from 'zustand'
import { call, on } from '../backend'
import { errText } from '../lib/format'
import { get, useStore } from '../store'
import type { Contract } from '../types'
import type { FuzzProgress, FuzzRun, FuzzTool, FuzzerStatus, Fuzzed } from './fuzz-types'
import { unfinished } from './tests-fuzzers-model'
import { useTests } from './tests-state'

export interface FuzzForm { tool: FuzzTool; contract: string; mode: FuzzRun['mode']; seconds: string; workers: string; sequence: string; corpus: boolean }
export interface FuzzerRun {
  request: FuzzRun
  /** As it was built when the run started. */
  contract: Contract
  version: string | null
  /** Milliseconds. */
  started: number
  /** Jobs newer than this one are the run's. */
  after: number
  running: boolean
  stopping: boolean
  samples: FuzzProgress[]
  result?: Fuzzed
  /** Functions that no call got to the end of, if only the lines that ran can tell. */
  unfinished?: string[]
  error?: { message: string; detail?: string }
}
interface State { root: string | null; form: FuzzForm; status?: FuzzerStatus[]; statusError?: string; run: FuzzerRun | null }

export const useFuzzers = create<State>(() => ({ root: null, form: { tool: 'medusa', contract: '', mode: 'property', seconds: '30', workers: '4', sequence: '100', corpus: true }, run: null }))
const put = useFuzzers.setState

export async function look() {
  put({ statusError: undefined })
  try {
    put({ status: await call<FuzzerStatus[]>('fuzzers.status') })
  } catch (e) {
    put({ statusError: errText(e) })
  }
}

on('fuzzer:progress', (p: FuzzProgress) => put((s) => (s.run?.running ? { run: { ...s.run, samples: [...s.run.samples, p] } } : {})))

export async function startFuzzer(contract: Contract) {
  const tests = useTests.getState()
  if (tests.running || tests.sweep?.running || tests.mutation?.running || tests.symbolic?.running || tests.campaigning) return
  const root = get().project?.root
  const { form, status } = useFuzzers.getState()
  const request: FuzzRun = {
    tool: form.tool, contract: contract.name, source: contract.source, mode: form.mode,
    seconds: Number(form.seconds), workers: Number(form.workers), sequence: Number(form.sequence), corpus: form.corpus,
  }
  const run: FuzzerRun = {
    request, contract, version: status?.find((t) => t.name === form.tool)?.version ?? null,
    started: Date.now(), after: get().jobs.at(-1)?.id ?? 0, running: true, stopping: false, samples: [],
  }
  put({ run })
  useTests.setState({ campaigning: true })
  const finish = (m: Partial<FuzzerRun>) => get().project?.root === root && put((s) => ({ run: s.run && { ...s.run, ...m, running: false, stopping: false } }))
  try {
    // As it is compiled: it may be edited during the run.
    const text = call<string>('project.read', { path: contract.source }).catch(() => '')
    const result = await call<Fuzzed>('fuzzers.run', request)
    finish({ result, unfinished: result.functions ? [] : unfinished(contract, request.mode, await text, result.lcov) })
  } catch (e) {
    finish(useFuzzers.getState().run?.stopping ? {} : { error: { message: errText(e), detail: (e as { detail?: string }).detail } })
  } finally {
    useTests.setState({ campaigning: false })
  }
}

/**
 * Cancels the run's processes, the build before the fuzzer and the fuzzer itself, also those that have
 * yet to appear.
 */
async function cancelRun(run: FuzzerRun, wanted: () => boolean) {
  const cancelled = new Set<number>()
  while (wanted()) {
    const job = get().jobs.findLast((j) => j.id > run.after && j.code === undefined && !cancelled.has(j.id) &&
      // Slither builds elsewhere, too, and may run at the same time.
      (j.tool === run.request.tool || (j.tool === 'forge' && !!j.set?.includes('FOUNDRY_BUILD_INFO_PATH'))))
    if (job) {
      cancelled.add(job.id)
      await call('job.cancel', { id: job.id })
    }
    await new Promise((r) => setTimeout(r, 50))
  }
}

export async function stopFuzzer() {
  const run = useFuzzers.getState().run
  if (!run?.running) return
  put({ run: { ...run, stopping: true } })
  await cancelRun(run, () => !!useFuzzers.getState().run?.running)
}

export function resetFor(root: string | null) {
  if (useFuzzers.getState().root === root) return
  // Nobody could see or stop it any more, and it would keep every other test from starting.
  const { run } = useFuzzers.getState()
  if (run?.running) void cancelRun(run, () => useTests.getState().campaigning)
  put((s) => ({ root, run: null, form: { ...s.form, contract: '' } }))
}
useStore.subscribe((s, prev) => {
  if (s.project?.root !== prev.project?.root) resetFor(s.project?.root ?? null)
})
