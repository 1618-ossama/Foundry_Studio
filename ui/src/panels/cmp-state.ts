/** The two executions being compared. Kept outside the panel, so other panels can fill them. */
import type { Hex } from 'viem'
import { create } from 'zustand'
import { call } from '../backend'
import { identify } from '../lib/chain'
import { errText, short } from '../lib/format'
import { nameOf } from '../lib/names'
import type { Build } from '../lib/built'
import { get, openPanel, useStore, type DebugTarget, type Label } from '../store'
import type { Contract } from '../types'
import { codeAt } from './dbg-creation'
import { load, type Run } from './dbg-load'
import { rangeAt } from './dbg-source'
import { asAddress, CALLS, top } from './dbg-trace'

export type Which = 'a' | 'b'
/** A finished run with everything needed to read it, so that it survives later builds and edits. */
export interface Side {
  run: Run
  labels: Record<string, Label>
  /** By lower-case address. */
  contracts: Record<string, Contract>
  builds: Record<string, Build>
  /** Project sources as they were when the run was captured, by path. */
  texts: Record<string, string>
  at: number
}
export interface Slot { target: DebugTarget; /** Contract whose code replaced the callee's. */ code?: Contract; side?: Side; loading?: boolean; error?: string }

export const useCompare = create<{ a?: Slot; b?: Slot }>(() => ({}))

/** Another project's runs mean nothing here. */
useStore.subscribe((s, p) => {
  if (s.project?.root !== p.project?.root) useCompare.setState({ a: undefined, b: undefined })
})

async function capture(run: Run, code?: Contract): Promise<Side> {
  const builds = run.test?.builds ?? get().builds
  const contracts: Record<string, Contract> = { ...run.test?.contracts }
  if (!run.test) {
    const addresses = new Set<Hex>(run.frames.flatMap((f) => [f.codeAddress, f.storageAddress]).filter((a): a is Hex => !!a))
    for (const s of run.steps) if (CALLS.test(s.op) && !s.op.startsWith('CREATE') && addresses.size < 200) addresses.add(asAddress(top(s, 1)))
    await Promise.all([...addresses].map(async (a) => {
      const c = await identify(a).catch(() => undefined)
      if (c) contracts[a.toLowerCase()] = c
    }))
    if (code && run.to) contracts[run.to.toLowerCase()] = code
  }
  const paths = new Set<string>()
  const seen = new Set<string>()
  for (const s of run.steps) {
    const c = codeAt(run, s, (x) => contracts[x.codeAddress?.toLowerCase() ?? ''])
    const key = `${run.frameOf[s.index]}|${s.codeAddress}|${s.pc}`
    if (!c || c.lab || c.embedded || seen.has(key)) continue
    seen.add(key)
    const path = builds[c.build ?? '']?.files[rangeAt(c, s.pc)?.file ?? -1]
    if (path) paths.add(path)
  }
  const texts: Record<string, string> = {}
  await Promise.all([...paths].map(async (path) => {
    const text = await call<string>('project.read', { path }).catch(() => undefined)
    if (text !== undefined) texts[path] = text
  }))
  return { run, labels: run.test?.labels ?? get().labels, contracts, builds, texts, at: Date.now() }
}

async function fill(which: Which, slot: Slot, run: () => Promise<Run>) {
  useCompare.setState({ [which]: { ...slot, loading: true, error: undefined } })
  const mine = useCompare.getState()[which]
  // The slot may have been emptied, refilled or swapped meanwhile.
  const settle = (next: Partial<Slot>) => {
    const s = useCompare.getState()
    const now = s.a === mine ? 'a' : s.b === mine ? 'b' : undefined
    if (now) useCompare.setState({ [now]: { ...slot, loading: false, error: undefined, ...next } })
  }
  try {
    settle({ side: await capture(await run(), slot.code) })
  } catch (e) {
    settle({ error: errText(e) })
  }
}

/** Runs `target` into a slot. */
export const put = (which: Which, target: DebugTarget, code?: Contract) => fill(which, { target, code }, () => load(target))

/** Runs a slot's target once more, keeping the old result on screen until then. */
export const again = (which: Which) => {
  const s = useCompare.getState()[which]
  if (s) void fill(which, s, () => load(s.target))
}

/**
 * Adds an execution from another panel and shows the comparison: it takes the empty place, or starts
 * a new comparison when both are taken. A run that is already loaded is kept as it is.
 */
export function addToCompare(what: DebugTarget | Run, code?: Contract) {
  const { a, b } = useCompare.getState()
  const which: Which = a && !b ? 'b' : 'a'
  if (which === 'a') useCompare.setState({ a: undefined, b: undefined })
  if ('steps' in what) void fill(which, { target: what.target, code }, async () => what)
  else void put(which, what, code)
  openPanel('compare')
}

/** Removing A moves B into its place. */
export const clear = (which: Which) => useCompare.setState((s) => (which === 'b' ? { b: undefined } : { a: s.b, b: undefined }))
export const swap = () => useCompare.setState((s) => ({ a: s.b, b: s.a }))

export function title({ target, code }: Slot): string {
  const what = target.kind === 'tx' ? `Transaction ${target.hash.slice(0, 10)}…` : target.kind === 'test' ? target.name : target.kind === 'code' ? 'Bytecode playground'
    : `Simulated call to ${target.request.to ? nameOf(get().labels, target.request.to) ?? short(target.request.to) : 'a new contract'}`
  return code ? `${what}, with the code of ${code.name}` : what
}
