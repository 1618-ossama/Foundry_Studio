// What the scanners report about the open project. Security and Audit show the same results, wherever they were run.
import { create } from 'zustand'
import { call } from '../backend'
import { errText } from '../lib/format'
import { places } from '../lib/solidity'
import { get, refreshFiles, useStore } from '../store'
import { merge, type Finding, type Report } from './sec-merge'

/** `version` is that of the files (`fsVersion`) when it began. `unread` are comments that silence something which could not be found out. */
export interface Result { found: Report[]; version: number; unread?: number }
interface State {
  lint?: Result
  /** Of analysers that are not part of Foundry, by name. */
  external: Record<string, Result>
  /** Of all of them, each flaw once. Nothing if nothing has been run. */
  findings?: Finding[]
  busy: boolean
  error?: { message: string; detail?: string }
}
const EMPTY: State = { lint: undefined, external: {}, findings: undefined, busy: false, error: undefined }
export const useScan = create<State>(() => EMPTY)

function put(p: Partial<State>) {
  useScan.setState((s) => {
    const { lint, external } = { ...s, ...p }
    // forge lint first, so that its wording names what several tools found.
    const results = [...(lint ? [lint] : []), ...Object.keys(external).sort().map((k) => external[k])]
    return { ...p, findings: results.length ? merge(results.flatMap((r) => r.found)) : undefined }
  })
}

/** Notes with each report the code it is about, which is how the audit knows it again. Without that, a decision has to be made anew. */
export async function anchored(found: Report[]): Promise<Report[]> {
  const files = [...new Set(found.flatMap((r) => r.file ?? []))]
  const read = new Map(await Promise.all(files.map(async (path) => [path, await call<string>('project.read', { path }).then(places, () => undefined)] as const)))
  return found.map((r) => ({ ...r, anchor: r.file && r.line ? read.get(r.file)?.anchor(r.line, r.column ?? 0) : undefined }))
}

let running: Promise<void> | undefined
/** Runs forge lint. Whoever asks while it runs waits for the same answer. It fails like the call itself. */
export const scan = (): Promise<void> => (running ??= lint().finally(() => (running = undefined)))
async function lint() {
  const root = get().project?.root, version = get().fsVersion
  put({ busy: true, error: undefined })
  try {
    const r = await call<{ found: Omit<Report, 'tool'>[]; unread: number }>('forge.lint')
    const found = await anchored(r.found.map((f) => ({ ...f, tool: 'forge lint' })))
    if (get().project?.root === root) put({ lint: { found, version, unread: r.unread }, busy: false })
  } catch (e) {
    if (get().project?.root === root) put({ lint: undefined, busy: false, error: { message: errText(e), detail: (e as { detail?: string }).detail } })
    throw e
  }
}
/** The same, unless there is a result for the files as they are. */
export const scanned = async () => { if (useScan.getState().lint?.version !== get().fsVersion) await scan() }

export function setResult(tool: string, result?: Result) {
  const { [tool]: _, ...rest } = useScan.getState().external
  put({ external: result ? { ...rest, [tool]: result } : rest })
}

/** Shows a file that the audit has written. It is no source, so results for the files before it still hold. */
export function ownFile() {
  const before = get().fsVersion
  refreshFiles()
  const now = get().fsVersion, moved = (r: Result) => (r.version === before ? { ...r, version: now } : r)
  useScan.setState((s) => ({ lint: s.lint && moved(s.lint), external: Object.fromEntries(Object.entries(s.external).map(([k, r]) => [k, moved(r)])) }))
}

useStore.subscribe((s, p) => {
  if (s.project?.root !== p.project?.root) {
    running = undefined
    useScan.setState(EMPTY)
  }
})
