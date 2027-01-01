// The audit of the open project. Every change is written to its file at once.
import { create as store } from 'zustand'
import { call } from '../backend'
import { errText } from '../lib/format'
import { places, type Places } from '../lib/solidity'
import { beforeLeaving, get, openPanel, toast, useStore } from '../store'
import { create, decisions, FILE, inScopeHashes, nextId, originOf, outcome, parse, placed, print, rating, template, type Audit, type Base, type Issue, type Placed, type Proof, type Surface } from './audit-model'
import type { Facts } from './audit-report'
import { ownFile, scanned, useScan } from './scan-state'
import { explained } from './sec-lints'
import type { Finding as Scanned } from './sec-merge'
import type { CoverageRun, FileCoverage } from './cov-model'
import { allTests, escapeRegex, parseResult } from './tests-model'
import { testOpts, useTests } from './tests-state'

interface State {
  root: string | null
  loading: boolean
  audit: Audit | null
  /** As last read or written, to notice changes made elsewhere. */
  text: string | null
  error: string | null
  /** By issue, where its code is now. */
  places: Record<string, Placed>
  /** Evidence is gathered anew in each session: it describes the code as it is. */
  surface?: Surface[]
  sources?: Record<string, string>
  coverage?: FileCoverage[]
  problems: string[]
  gathering: string | null
  /** What the Findings tab shows: the id of an issue, or the key of something a scanner reports. */
  selected: string | null
  tab: 'scope' | 'surface' | 'checklist' | 'findings' | 'report'
}
const EMPTY: State = { root: null, loading: false, audit: null, text: null, error: null, places: {}, surface: undefined, sources: undefined, coverage: undefined, problems: [], gathering: null, selected: null, tab: 'scope' }
export const useAudit = store<State>(() => EMPTY)
const put = useAudit.setState
const now = useAudit.getState

const read = () => call<string>('project.read', { path: FILE }).catch(() => null)

let writing: Promise<unknown> = Promise.resolve()
/** Changes made here so far. */
let edits = 0
let unsaved = false

/** The files that issues are about, as they are now: each is read once for each state of the project. */
let texts: { of: string; files: Map<string, Promise<Places | null>> } = { of: '', files: new Map() }
function fileOf(path: string): Promise<Places | null> {
  const of = `${now().root}\n${get().fsVersion}`
  if (texts.of !== of) texts = { of, files: new Map() }
  if (!texts.files.has(path)) texts.files.set(path, call<string>('project.read', { path }).then(places, () => null))
  return texts.files.get(path)!
}
let following = 0
/** Finds the code of every issue again. */
async function follow() {
  const mine = ++following, { root, audit } = now()
  const found = await Promise.all((audit?.issues ?? []).map(async (i) => [i.id, i.file && i.line ? placed(i, await fileOf(i.file)) : undefined] as const))
  if (mine === following && now().root === root) put({ places: Object.fromEntries(found.flatMap(([id, at]) => (at ? [[id, at]] : []))) })
}

async function load() {
  const root = get().project?.root ?? null
  if (!root) return put({ ...EMPTY })
  const fresh = now().root !== root
  if (fresh) {
    put({ ...EMPTY, root, loading: true })
    unsaved = false
  }
  // What is read counts only if nothing was changed here meanwhile: it could be older than that change.
  let text: string | null, before: number
  do {
    before = edits
    await writing.catch(() => {})
    text = await read()
    if (now().root !== root || get().project?.root !== root) return
    // What could not be saved is only here.
    if (unsaved) return
  } while (edits !== before)
  if (!fresh && text === now().text) return
  if (text === null) return put({ loading: false, audit: null, text: null, error: null })
  try {
    put({ loading: false, audit: parse(text), text, error: null })
    void follow()
  } catch (e) {
    put({ loading: false, audit: null, text, error: errText(e) })
  }
}

export function change(f: (a: Audit) => Audit) {
  const { audit, root } = now()
  if (!audit || !root) return
  const next = f(audit), text = print(next)
  edits++
  put({ audit: next, text })
  void follow()
  writing = writing.catch(() => {}).then(() => call('audit.save', { root, text }))
  writing.then(() => (unsaved = false), (e) => {
    unsaved = now().root === root
    toast('error', `The audit was not saved: ${errText(e)}. It is kept here; change anything to try again.`)
  })
}
export async function begin() {
  const project = get().project
  if (!project || now().audit || now().error) return
  put({ audit: create(project.name, Date.now()), text: null })
  change((a) => a)
  await writing
  ownFile()
}

export const patchIssue = (id: string, p: Partial<Issue>) => change((a) => ({ ...a, issues: a.issues.map((i) => (i.id === id ? { ...i, ...p } : i)) }))

/** Moves an issue to another place, and notes the code that is there now. */
export async function placeIssue(id: string, p: Partial<Pick<Issue, 'file' | 'line'>> = {}) {
  const was = now().audit?.issues.find((i) => i.id === id), root = now().root
  if (!was) return
  const { file, line } = { file: was.file, line: now().places[id]?.line ?? was.line, ...p }
  const anchor = file && line ? (await fileOf(file))?.anchor(line) : undefined
  if (now().root === root) patchIssue(id, { file, line, anchor })
}

/** Records an issue, starting the audit if there is none, and shows it. */
export async function addIssue(p: Partial<Issue>, show = true): Promise<string | undefined> {
  await load()
  if (now().error) return void toast('error', now().error!)
  await begin()
  const { audit } = now()
  if (!audit) return
  // What a scanner reports has been looked for by its code. Its line may be that of another one in the audit.
  const same = p.origin && !p.anchor && audit.issues.find((i) => i.origin === p.origin && i.file === (p.file ?? '') && i.line === (p.line ?? 0))
  if (same) toast('info', `Already in the audit as ${same.id}`)
  const id = same ? same.id : nextId(audit.issues)
  if (!same) {
    change((a) => ({ ...a, issues: [...a.issues, { id, title: '', impact: 'medium', likelihood: 'medium', status: 'open', file: '', line: 0, description: '', recommendation: '', ...p }] }))
    if (show) toast('info', `Added to the audit as ${id}`)
    if (p.file && p.line && !p.anchor) await placeIssue(id)
  }
  put({ selected: id, tab: 'findings' })
  if (show) openPanel('audit')
  return id
}

/** Takes up what a scanner reports: as a finding, or as no flaw, which keeps it out of the report. Said again of code that has changed, it holds for the code as it is now. */
export async function record(f: Scanned, status: 'open' | 'rejected', show = true): Promise<string | undefined> {
  const all = useScan.getState().findings ?? []
  const here = { file: f.file ?? '', line: f.line ?? 0, origin: originOf(f.sources[0]), anchor: f.sources[0].anchor }
  const { audit } = now(), was = audit && decisions(audit.issues, all).get(f)
  if (was) {
    const { id } = was.issue, back = was.issue.status === 'rejected' && status === 'open'
    if (!was.sure || back) patchIssue(id, { ...(!was.sure && here), ...(back && { status }) })
    put({ selected: id, tab: 'findings' })
    if (show && status === 'open') openPanel('audit')
    else if (show) toast('info', `${id} holds for the code as it is now`)
    return id
  }
  const known = explained(f)
  const issue = { title: f.message, ...here, ...rating(f.severity), status, ...(known && { description: `${known.why} ${known.exploit}`, recommendation: known.fix }) }
  const id = await addIssue(issue, show && status === 'open')
  if (id && show && status === 'rejected') toast('info', `Set aside as ${id}, not a flaw`)
  return id
}

/** The contracts that `surface` is about. */
let described: unknown

/** Reads the code and runs the quick tools. Each may fail without losing the others. */
export async function gather() {
  const { root } = now()
  if (!root || now().gathering) return
  const problems: string[] = []
  const part = async <T,>(what: string, f: () => Promise<T>, keep: (v: T) => Partial<State>) => {
    if (now().root !== root) return
    put({ gathering: what })
    try {
      const v = await f()
      if (now().root === root) put(keep(v))
    } catch (e) {
      problems.push(`${what}: ${errText(e)}`)
    }
  }
  described = get().contracts
  await part('Reading the contracts', () => call<Surface[]>('audit.surface'), (surface) => ({ surface }))
  await part('Hashing the sources', () => call<Record<string, string>>('audit.sources'), (sources) => ({ sources }))
  await part('Running forge lint', scanned, () => ({}))
  await part('Measuring coverage', () => call<CoverageRun>('forge.coverage', {}), ({ files }) => ({ coverage: files }))
  if (now().root === root) put({ gathering: null, problems })
}

/** Writes a test, unless there is a file in its place. Says whether the file now holds this text. */
async function writeNew(path: string, content: string): Promise<boolean> {
  try {
    return (await call<string>('project.read', { path })) === content
  } catch (e) {
    if (!/No such file/.test(errText(e))) return false
  }
  await call('project.write', { path, content })
  ownFile()
  return true
}

/**
 * Records an issue and writes the test that proves it. Where that cannot be done, the issue is recorded
 * all the same, with `otherwise` as its proof if there is one.
 */
export async function addProven(p: Partial<Issue>, make: (id: string, testDir: string) => Proof & { code: string }, otherwise?: Proof) {
  const id = await addIssue(p)
  const issue = now().audit?.issues.find((i) => i.id === id)
  if (!id || !issue || issue.proof) return
  try {
    const { code, ...proof } = make(id, get().project!.test)
    if (!(await writeNew(proof.path, code))) throw new Error(`${proof.path} exists already and was left as it is`)
    patchIssue(id, { proof })
    toast('info', `Its proof is in ${proof.path}`)
  } catch (e) {
    const why = errText(e).replace(/\.$/, '')
    if (otherwise) patchIssue(id, { proof: otherwise })
    else {
      const note = `No test could be written to prove this: ${why}.`
      if (!issue.description.includes(note)) patchIssue(id, { description: [issue.description, note].filter(Boolean).join('\n\n') })
    }
    toast('note', `${id} is in the audit, ${otherwise ? 'with the failing test as its proof' : 'without a proof'}: ${why}.`)
  }
}

export async function writeProof(i: Issue, base?: Base) {
  const c = now().surface?.find((s) => s.file === i.file && s.kind === 'contract')
  const { code, ...proof } = template(i, get().project!.test, c && { name: c.name, file: c.file }, base)
  await writeNew(proof.path, code)
  patchIssue(i.id, { proof })
  return proof.path
}

/** What the report says beyond the audit itself. Whatever cannot be found out is left out. */
export async function reportFacts(proofs: string[], used: string[]): Promise<Facts> {
  const root = get().project!.root
  const read = await Promise.all(proofs.map((path) => call<string>('project.read', { path }).catch(() => null)))
  const found = read.flatMap((code) => (code === null ? [] : [code]))
  const status = async <T,>(method: string) => (used.length ? await call<T>(method).catch(() => undefined) : undefined)
  const [cleaned, toolchain, analysers, fuzzers] = await Promise.all([
    call<{ texts: string[]; settings: Facts['settings'] }>('report.clean', { root, texts: found }),
    call<{ tools: { name: string; version: string | null }[] }>('toolchain.status').catch(() => undefined),
    status<{ name: string; version: string | null }[]>('analysers.status'),
    status<{ name: string; version: string | null }[]>('fuzzers.status'),
  ])
  const versions = new Map([...(analysers ?? []), ...(fuzzers ?? [])].map((t) => [t.name, t.version]))
  let n = 0
  return {
    proofs: Object.fromEntries(proofs.map((path, i) => [path, read[i] === null ? null : cleaned.texts[n++]])),
    forge: toolchain?.tools.find((t) => t.name === 'forge')?.version ?? null,
    settings: cleaned.settings,
    others: used.map((name) => ({ name, version: versions.get(name) ?? null })),
  }
}

/** Runs the proof, and remembers which sources it ran against. */
export async function runProof(id: string) {
  const { root } = now()
  const proof = now().audit?.issues.find((i) => i.id === id)?.proof
  if (!proof || !root) return
  const sources = await call<Record<string, string>>('audit.sources')
  const { matchTest: _t, matchContract: _c, matchPath: _p, ...conditions } = testOpts(useTests.getState().form) as Record<string, unknown>
  const result = await call<Record<string, any>>('forge.test', { ...conditions, matchPath: proof.path, matchContract: `^${escapeRegex(proof.contract)}$`, matchTest: `^${escapeRegex(proof.test)}\\(` })
  if (now().root !== root) return
  const test = allTests(parseResult(result)).find((t) => t.fn === proof.test || t.kind === 'setup')
  const { audit } = now()
  if (!audit) return
  put({ sources })
  patchIssue(id, { proof: { ...proof, last: { ...outcome(proof, test), at: Date.now(), sources: inScopeHashes(audit, sources) } } })
}

/** Fields that hold text their owner has not been given yet. */
export const typing = new Set<() => void>()
beforeLeaving.add(async () => {
  for (const commit of typing) commit()
  await writing.catch(() => {})
})

useStore.subscribe((s, p) => {
  if (s.project?.root !== p.project?.root || s.fsVersion !== p.fsVersion) void load().then(follow)
  // What was read from the code no longer describes it. It is read again for whoever looks at it.
  if (now().surface && !now().gathering && described !== s.contracts && s.shown.includes('audit')) {
    described = s.contracts
    void call<Surface[]>('audit.surface').then((surface) => put({ surface }), () => {})
  }
  if (s.fsVersion !== p.fsVersion && now().sources) void call<Record<string, string>>('audit.sources').then((sources) => put({ sources }), () => {})
})
void load()
