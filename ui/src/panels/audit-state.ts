// The audit of the open project. Every change is written to its file at once.
import { create as store } from 'zustand'
import { call } from '../backend'
import { errText } from '../lib/format'
import { places, type Places } from '../lib/solidity'
import { beforeLeaving, build, get, openPanel, toast, useStore } from '../store'
import { keep, parseKept, type Kept } from './audit-changes'
import { create, decisions, FILE, inScopeHashes, nextId, nextRemark, originOf, outcome, parse, placed, print, ran, rating, template, type Audit, type Base, type Issue, type Placed, type Proof, type Remark, type Surface } from './audit-model'
import type { Facts } from './audit-report'
import { ownFile, scanned, useScan } from './scan-state'
import { explained } from './sec-lints'
import type { Finding as Scanned } from './sec-merge'
import type { CoverageRun, FileCoverage } from './cov-model'
import { allTests, escapeGlob, escapeRegex, parseResult } from './tests-model'
import { testOpts, useTests } from './tests-state'

interface State {
  root: string | null
  loading: boolean
  audit: Audit | null
  /** As last read or written, to notice changes made elsewhere. */
  text: string | null
  error: string | null
  /** By issue and by remark, where its code is now. */
  places: Record<string, Placed>
  /** Evidence is gathered anew in each session: it describes the code as it is. */
  surface?: Surface[]
  sources?: Record<string, string>
  coverage?: FileCoverage[]
  /** The sources as they are, and the version they are compared with: null if none is kept. Read when something shows them. */
  texts?: Record<string, string>
  kept?: Kept | null
  keptError?: string
  /** The commit that is checked out, if there is one. */
  commit?: string | null
  proving: boolean
  problems: string[]
  gathering: string | null
  /** What the Findings tab shows: the id of an issue, or the key of something a scanner reports. */
  selected: string | null
  tab: 'scope' | 'surface' | 'reading' | 'checklist' | 'findings' | 'changes' | 'report'
}
const EMPTY: State = { root: null, loading: false, audit: null, text: null, error: null, places: {}, surface: undefined, sources: undefined, coverage: undefined, texts: undefined, kept: undefined, keptError: undefined, commit: undefined, proving: false, problems: [], gathering: null, selected: null, tab: 'scope' }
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
/** Finds the code of every issue and remark again. */
async function follow() {
  const mine = ++following, { root, audit } = now()
  const found = await Promise.all([...(audit?.issues ?? []), ...(audit?.remarks ?? [])].map(async (i) => [i.id, i.file && i.line ? placed(i, await fileOf(i.file)) : undefined] as const))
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
  const commit = await call<string | null>('audit.commit').catch(() => null)
  if (get().project?.root !== project.root || now().audit) return
  put({ audit: { ...create(project.name, Date.now()), commit: commit ?? '' }, text: null })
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

// ---- reading ----

/** Notes what has been read, and the code it had then; without that, that it has not. */
export const markRead = (pieces: { key: string; of: string }[], yes: boolean) => change((a) => {
  const read = { ...a.read }
  for (const { key, of } of pieces) if (yes) read[key] = of; else delete read[key]
  return { ...a, read }
})

export function addRemark(r: Omit<Remark, 'id'>): string {
  const id = nextRemark(now().audit!.remarks)
  change((a) => ({ ...a, remarks: [...a.remarks, { id, ...r }] }))
  return id
}
export const patchRemark = (id: string, p: Partial<Remark>) => change((a) => ({ ...a, remarks: a.remarks.map((r) => (r.id === id ? { ...r, ...p } : r)) }))
export const removeRemark = (id: string) => change((a) => ({ ...a, remarks: a.remarks.filter((r) => r.id !== id) }))
/** Says of a remark that it holds for the code as it is now. */
export async function confirmRemark(r: Remark) {
  const root = now().root, line = now().places[r.id]?.line ?? r.line
  const anchor = (await fileOf(r.file))?.anchor(line)
  if (now().root === root) patchRemark(r.id, { line, anchor })
}
/** What was noted turns out to be a flaw. */
export async function promote(r: Remark) {
  const title = r.text.trim().split('\n')[0].slice(0, 300), line = now().places[r.id]?.line ?? r.line
  const id = await addIssue({ title, description: [r.text.trim(), r.answer?.trim()].filter(Boolean).join('\n\n'), file: r.file, line, anchor: r.anchor }, false)
  if (!id) return
  removeRemark(r.id)
  openPanel('audit')
}

// ---- versions of the code ----

let reading = 0
/** Reads the sources as they are and the version they are compared with. */
export async function readVersions() {
  const { root, audit } = now(), mine = ++reading
  if (!root || !audit) return
  const files = [...new Set(audit.scope.map((id) => id.slice(0, id.lastIndexOf(':'))))]
  const [texts, kept] = await Promise.all([call<Record<string, string>>('audit.texts', { files }), call<string | null>('audit.kept')])
  if (mine !== reading || now().root !== root) return
  try {
    put({ texts, kept: kept === null ? null : parseKept(kept), keptError: undefined })
  } catch (e) {
    put({ texts, kept: null, keptError: errText(e) })
  }
}
async function save(root: string, kept: Kept | null) {
  await call('audit.save', { root, kept: true, text: kept ? `${JSON.stringify(kept, null, 1)}\n` : '' })
  ownFile()
  if (now().root === root) put({ kept, keptError: undefined })
}
/** Keeps the sources as they are, with the storage layout and interface that the compiler gives them. */
export async function keepThis(label: string) {
  const { root } = now()
  if (!root) return
  const built = await build()
  await readVersions()
  if (now().root !== root || !now().texts) return
  await save(root, keep(label, now().texts!, built ? get().contracts : [], Date.now()))
  if (!built) toast('note', 'The sources are kept. There is no build of them, so their storage layout and interface are not.')
}
/** Takes an earlier version from a folder. It is not built there, so only its sources are known. */
export async function keepFolder(from: string) {
  const { root } = now()
  if (!root) return
  const files = await call<Record<string, string>>('audit.texts', { from })
  if (now().root === root) await save(root, keep(from.replace(/\/+$/, '').split('/').pop() || from, files, [], Date.now()))
}
export const forgetKept = async () => { const { root } = now(); if (root) await save(root, null) }

export async function readCommit() {
  const { root } = now()
  const commit = await call<string | null>('audit.commit').catch(() => null)
  if (root && now().root === root) put({ commit })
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

/** Runs these proofs, or all of them, at once, and remembers which sources they ran against. */
export async function runProofs(ids?: string[]) {
  const { root, audit } = now()
  const proofs = (audit?.issues ?? []).flatMap((i) => (i.proof && (ids ? ids.includes(i.id) : i.status !== 'rejected') ? [{ id: i.id, ...i.proof }] : []))
  if (!root || !proofs.length || now().proving) return
  put({ proving: true })
  try {
    const sources = await call<Record<string, string>>('audit.sources')
    const any = (names: string[], escape: (s: string) => string) => [...new Set(names)].map(escape)
    const paths = any(proofs.map((p) => p.path), (p) => escapeGlob(p).replace(/,/g, '\\,'))
    const { matchTest: _t, matchContract: _c, matchPath: _p, ...conditions } = testOpts(useTests.getState().form) as Record<string, unknown>
    const result = await call<Record<string, any>>('forge.test', {
      ...conditions, matchPath: paths.length > 1 ? `{${paths.join(',')}}` : paths[0],
      matchContract: `^(${any(proofs.map((p) => p.contract), escapeRegex).join('|')})$`, matchTest: `^(${any(proofs.map((p) => p.test), escapeRegex).join('|')})\\(`,
    })
    if (now().root !== root) return
    const tests = allTests(parseResult(result)), at = Date.now()
    put({ sources })
    change((a) => ({ ...a, issues: a.issues.map((i) => {
      const p = proofs.find((p) => p.id === i.id)
      // Another test may have taken its place meanwhile.
      if (!p || !i.proof || p.path !== i.proof.path || p.contract !== i.proof.contract || p.test !== i.proof.test || p.shows !== i.proof.shows) return i
      const test = tests.find((t) => t.path === p.path && t.contract === p.contract && (t.fn === p.test || t.kind === 'setup'))
      return { ...i, proof: ran(i.proof, { ...outcome(i.proof, test), at, sources: inScopeHashes(a, sources) }) }
    }) }))
  } finally {
    if (now().root === root) put({ proving: false })
  }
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
