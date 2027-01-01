// An audit as it is kept in the project's `audit/audit.json`. The file may come from anyone, so it
// is checked field by field when it is read.
import type { Anchor, Places } from '../lib/solidity'
import type { Contract } from '../types'
import type { Finding as Scanned, Report } from './sec-merge'
import { classOf } from './sec-merge'
import { untested, untestedText, type Test } from './tests-model'

export const FILE = 'audit/audit.json'
export type Level = 'high' | 'medium' | 'low'
export type Severity = 'critical' | Level | 'info'
export type Status = 'open' | 'fixed' | 'accepted' | 'rejected'
export type Answer = 'todo' | 'ok' | 'issue' | 'na'

export interface ProofRun {
  /** Null if the test did not run, or is not written yet. */
  reproduced: boolean | null
  reason?: string
  at: number
  /** Hash of each file in scope at that moment. */
  sources: Record<string, string>
}
export interface Proof { path: string; contract: string; test: string; /** What the test does while the flaw exists. */ shows: 'passes' | 'fails'; last?: ProofRun; /** The latest run that showed the flaw, if `last` no longer does. */ before?: ProofRun }
export interface Issue {
  id: string
  title: string
  impact: Level | 'none'
  likelihood: Level
  status: Status
  file: string
  line: number
  description: string
  recommendation: string
  /** What pointed to it: `forge lint: reentrancy-eth`. */
  origin?: string
  /** The code at `line`, as it was when this was written or last confirmed. Missing in audits of version 0.1.0, which noted only the line. */
  anchor?: Anchor
  proof?: Proof
}
/** Something written down at a line while reading. It goes along with the code. */
export interface Remark {
  id: string
  kind: 'note' | 'question'
  text: string
  file: string
  line: number
  anchor?: Anchor
  /** Of a question. One without it is open. */
  answer?: string
}
export interface Audit {
  version: 1
  title: string
  created: number
  /** `path:Name` of the contracts in scope. */
  scope: string[]
  notes: string
  checklist: Record<string, { answer: Answer; note: string }>
  issues: Issue[]
  /** What is under review, in the words of whoever keeps it: mostly a commit. */
  commit: string
  remarks: Remark[]
  /** What has been read, as `path:Contract.function(types)`, and the code it had then: see `Unit.of`. */
  read: Record<string, string>
}

export const create = (title: string, now: number): Audit => ({ version: 1, title, created: now, scope: [], notes: '', checklist: {}, issues: [], commit: '', remarks: [], read: {} })

const MATRIX: Record<Level, Record<Level, Severity>> = {
  high: { high: 'critical', medium: 'high', low: 'medium' },
  medium: { high: 'high', medium: 'medium', low: 'low' },
  low: { high: 'medium', medium: 'low', low: 'low' },
}
export const severity = (i: Pick<Issue, 'impact' | 'likelihood'>): Severity => (i.impact === 'none' ? 'info' : MATRIX[i.impact][i.likelihood])
export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'info']
export const bySeverity = (issues: Issue[]) => [...issues].sort((a, b) => SEVERITIES.indexOf(severity(a)) - SEVERITIES.indexOf(severity(b)) || a.id.localeCompare(b.id, 'en', { numeric: true }))

export const nextRemark = (remarks: Remark[]) => `N-${Math.max(0, ...remarks.map((r) => Number(r.id.slice(2)))) + 1}`
/** Whether a piece of code has been read as it is now, or before it changed. `of` is what it looks like now. */
export const readState = (read: Record<string, string>, key: string, of: string): 'read' | 'changed' | 'unread' => (!(key in read) ? 'unread' : read[key] === of ? 'read' : 'changed')
export const unanswered = (r: Remark) => r.kind === 'question' && !r.answer?.trim()

/** Ids are never reused: a report may already name a deleted one. */
export function nextId(issues: Issue[], checked: string[] = []): string {
  const used = [...issues.map((i) => i.id), ...checked].map((id) => Number(/^F-(\d+)$/.exec(id)?.[1] ?? 0))
  return `F-${String(Math.max(0, ...used) + 1).padStart(2, '0')}`
}

export function parse(text: string): Audit {
  const bad = (what: string): never => { throw new Error(`${FILE} cannot be read: ${what}. It was left as it is.`) }
  let raw: any
  try {
    raw = JSON.parse(text)
  } catch {
    return bad('it is not valid JSON')
  }
  const object = (x: unknown, at: string): Record<string, any> => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, any>) : bad(`${at} is not an object`))
  const str = (x: unknown, at: string, max = 100_000): string => (typeof x === 'string' && x.length <= max ? x : bad(`${at} is not text`))
  const num = (x: unknown, at: string): number => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : bad(`${at} is not a number`))
  const list = (x: unknown, at: string): unknown[] => (Array.isArray(x) && x.length <= 5000 ? x : bad(`${at} is not a list`))
  const one = <T extends string>(x: unknown, of: readonly T[], at: string): T => (of.includes(x as T) ? (x as T) : bad(`${at} is "${String(x).slice(0, 30)}"`))
  const path = (x: unknown, at: string) => (/^$|^(?!\/)(?!.*(^|\/)\.\.(\/|$))[^\0\n]+$/.test(str(x, at, 400)) ? (x as string) : bad(`${at} is not a path inside the project`))
  const name = (x: unknown, at: string) => (/^[\w$]+$/.test(str(x, at, 200)) ? (x as string) : bad(`${at} is not a name`))
  const d = object(raw, 'the file')
  // Version 2 has what version 0.1.0 of the app would lose: see `print`.
  if (d.version !== 1 && d.version !== 2) bad(`it has version ${String(d.version).slice(0, 20)}, and this app reads versions 1 and 2`)
  const run = (x: unknown, at: string): ProofRun => {
    const r = object(x, at)
    return {
      reproduced: r.reproduced === null || typeof r.reproduced === 'boolean' ? r.reproduced : bad(`${at}.reproduced is wrong`),
      ...(r.reason === undefined ? {} : { reason: str(r.reason, `${at}.reason`) }),
      at: num(r.at, `${at}.at`),
      sources: Object.fromEntries(Object.entries(object(r.sources, `${at}.sources`)).map(([k, v]) => [k, str(v, at, 100)])),
    }
  }
  const anchor = (x: unknown, at: string): Anchor => {
    const a = object(x, at)
    return { in: str(a.in, `${at}.in`, 1000), of: str(a.of, `${at}.of`, 64), code: str(a.code, `${at}.code`, 1000), nth: num(a.nth, `${at}.nth`), at: num(a.at, `${at}.at`) }
  }
  const ids = new Set<string>()
  const id = (x: unknown, at: string, form: RegExp) => (form.test(str(x, `${at}.id`, 20)) && !ids.has(x as string) ? (ids.add(x as string), x as string) : bad(`${at}.id is missing, wrong or used twice`))
  return {
    version: 1,
    commit: d.commit === undefined ? '' : str(d.commit, 'commit', 200),
    remarks: d.remarks === undefined ? [] : list(d.remarks, 'remarks').map((x, n): Remark => {
      const at = `remarks[${n}]`, r = object(x, at)
      return {
        id: id(r.id, at, /^N-\d{1,6}$/), kind: one(r.kind, ['note', 'question'] as const, `${at}.kind`), text: str(r.text, `${at}.text`), file: path(r.file, `${at}.file`), line: num(r.line, `${at}.line`),
        ...(r.anchor === undefined ? {} : { anchor: anchor(r.anchor, `${at}.anchor`) }), ...(r.answer === undefined ? {} : { answer: str(r.answer, `${at}.answer`) }),
      }
    }),
    read: d.read === undefined ? {} : Object.fromEntries(Object.entries(object(d.read, 'read')).map(([k, v]) => [str(k, 'read', 1000), str(v, 'read', 64)])),
    title: str(d.title, 'title', 200),
    created: num(d.created, 'created'),
    scope: list(d.scope, 'scope').map((s) => str(s, 'scope', 500)),
    notes: str(d.notes, 'notes'),
    checklist: Object.fromEntries(Object.entries(object(d.checklist, 'checklist')).map(([k, v]) => {
      const c = object(v, `checklist.${k}`)
      return [k, { answer: one(c.answer, ['todo', 'ok', 'issue', 'na'] as const, `checklist.${k}`), note: str(c.note, `checklist.${k}`) }]
    })),
    issues: list(d.issues, 'issues').map((x, n): Issue => {
      const at = `issues[${n}]`, i = object(x, at)
      const p = i.proof === undefined ? undefined : object(i.proof, `${at}.proof`)
      return {
        id: id(i.id, at, /^F-\d{1,6}$/),
        title: str(i.title, `${at}.title`, 300),
        impact: one(i.impact, ['high', 'medium', 'low', 'none'] as const, `${at}.impact`),
        likelihood: one(i.likelihood, ['high', 'medium', 'low'] as const, `${at}.likelihood`),
        status: one(i.status, ['open', 'fixed', 'accepted', 'rejected'] as const, `${at}.status`),
        file: path(i.file, `${at}.file`),
        line: num(i.line, `${at}.line`),
        description: str(i.description, `${at}.description`),
        recommendation: str(i.recommendation, `${at}.recommendation`),
        ...(i.origin === undefined ? {} : { origin: str(i.origin, `${at}.origin`, 300) }),
        ...(i.anchor === undefined ? {} : { anchor: anchor(i.anchor, `${at}.anchor`) }),
        ...(p && {
          proof: {
            path: path(p.path, `${at}.proof.path`), contract: name(p.contract, `${at}.proof.contract`), test: name(p.test, `${at}.proof.test`),
            shows: one(p.shows, ['passes', 'fails'] as const, `${at}.proof.shows`), ...(p.last === undefined ? {} : { last: run(p.last, `${at}.proof.last`) }),
            ...(p.before === undefined ? {} : { before: run(p.before, `${at}.proof.before`) }),
          },
        }),
      }
    }),
  }
}
/** An older app would read the file without what it does not know, and write it back without that. So it gets a number that it refuses. */
export function print({ version: _, commit, remarks, read, ...a }: Audit): string {
  const more = { ...(commit && { commit }), ...(remarks.length && { remarks }), ...(Object.keys(read).length && { read }) }
  return `${JSON.stringify({ version: Object.keys(more).length ? 2 : 1, ...a, ...more }, null, 2)}\n`
}

// ---- attack surface ----

export interface Entry {
  signature: string
  kind: string
  mutability: string
  /** Where it is written, which for an inherited function is another file than the contract's. */
  file: string
  line: number
  declaredIn: string
  modifiers: string[]
  /**
   * `caller`: only certain accounts get past. `origin`: the same, by tx.origin. `own`: anyone who names
   * themselves. `partly`: the caller matters, but others may get past, too.
   */
  guards: { text: string; how: 'caller' | 'origin' | 'own' | 'partly'; /** What a helper looks at that answers it. */ means?: string | null }[]
  writes: { name: string; file: string; line: number }[]
  lateWrites: string[]
  calls: { kind: string; to: string; name: string; value: boolean; file: string; line: number }[]
  flags: string[]
  /** `path:line` of every function and modifier that it runs, itself included. */
  reach: string[]
}
export interface Surface { id: string; name: string; file: string; line: number; kind: string; lines: number; entries: Entry[] }

export const changes = (e: Entry) => e.mutability !== 'view' && e.mutability !== 'pure'
export const open = (e: Entry) => changes(e) && !e.guards.some((g) => g.how === 'caller' || g.how === 'origin')
/** Calls that hand control to code outside the project's knowledge. */
export const outside = (e: Entry) => e.calls.filter((c) => c.kind !== 'view' && c.kind !== 'create')
/** Questions to other contracts, such as for a price. What they answer is taken for true. */
export const reads = (e: Entry) => e.calls.filter((c) => c.kind === 'view')

// ---- checklist ----

export interface Check {
  id: string
  title: string
  ask: string[]
  /** Lint ids, under forge's name for the flaw. */
  lints: string[]
  /** Functions worth reading for this. */
  look?: (e: Entry) => boolean
  looking?: string
}

export const CHECKLIST: Check[] = [
  { id: 'access', title: 'Access control', looking: 'change state for anyone who calls',
    ask: ['Is every function that anyone may call meant to be open to anyone?', 'Do the guards compare the right account, and can it be changed or lost?', 'Can a guarded action be reached by another path?'],
    lints: ['arbitrary-send-eth', 'arbitrary-send-erc20', 'controlled-delegatecall', 'missing-events-access-control', 'protected-vars', 'incorrect-modifier'], look: (e) => open(e) && e.writes.length > 0 },
  { id: 'reentrancy', title: 'Reentrancy', looking: 'write state after calling out',
    ask: ['Is state settled before every call to another contract?', 'Could another function be entered meanwhile, and see half-updated state?', 'Do views that others rely on give wrong answers during a call?'],
    lints: ['reentrancy-eth', 'reentrancy-no-eth', 'reentrancy-events'], look: (e) => e.lateWrites.length > 0 },
  { id: 'origin', title: 'Who is calling', looking: 'use tx.origin',
    ask: ['Is msg.sender used for authorisation, never tx.origin?', 'Do relayers, multisigs and smart accounts work as callers?'],
    lints: ['tx-origin'], look: (e) => e.flags.includes('txOrigin') || e.guards.some((g) => g.how === 'origin') },
  { id: 'oracle', title: 'Prices and other outside data', looking: 'read other contracts and then act',
    ask: ['Can a price be moved within one transaction, for example with a flash loan?', 'Is stale or missing data noticed?', 'What does the contract do when the source reverts?'],
    lints: [], look: (e) => changes(e) && e.calls.some((c) => c.kind === 'view') },
  { id: 'signatures', title: 'Signatures', looking: 'recover signers',
    ask: ['Does a signed message name the contract, the chain and a nonce, so that it works once and in one place?', 'Is the zero address refused as a signer?', 'Do signatures expire?'],
    lints: ['ecrecover', 'encode-packed-collision'], look: (e) => e.flags.includes('ecrecover') || e.flags.includes('encodePacked') },
  { id: 'upgrades', title: 'Upgrades and initialisation', looking: 'delegate to other code, or initialise',
    ask: ['Can an initialiser be called twice, or by somebody else first?', 'Does the storage layout stay compatible between versions?', 'Who can change the implementation?'],
    lints: ['uninitialized-state', 'controlled-delegatecall', 'delegatecall-loop'], look: (e) => e.calls.some((c) => c.kind === 'delegatecall') || /^(initiali[sz]e|init|setUp|upgrade)/i.test(e.signature) },
  { id: 'rounding', title: 'Arithmetic and rounding', looking: 'divide or skip overflow checks',
    ask: ['Does rounding favour the protocol, and what do many tiny amounts add up to?', 'Can the first user of an empty pool set a rate that harms the next?', 'Are casts to smaller types checked?'],
    lints: ['divide-before-multiply', 'unsafe-typecast', 'incorrect-exp', 'incorrect-shift'], look: (e) => changes(e) && (e.flags.includes('division') || e.flags.includes('unchecked')) },
  { id: 'calls', title: 'Calls to other contracts', looking: 'call out',
    ask: ['Is the result of every call checked?', 'Is each address called trusted, or chosen by the user?', 'Do tokens that return nothing, take a fee or call back break anything?'],
    lints: ['unchecked-call', 'unused-return', 'erc20-unchecked-transfer', 'return-bomb', 'low-level-calls'], look: (e) => outside(e).length > 0 },
  { id: 'dos', title: 'Denial of service', looking: 'call out in a loop',
    ask: ['Can one account make a function revert for everyone?', 'Can a list grow until going through it costs too much gas?', 'Does anything depend on an exact balance?'],
    lints: ['calls-loop', 'costly-loop', 'msg-value-loop'], look: (e) => e.flags.includes('callInLoop') },
  { id: 'chance', title: 'Time and randomness', looking: 'use the time or block data',
    ask: ['Is anything of value decided by numbers a block producer can influence, or anyone can compute first?', 'Do deadlines hold if a block comes late?'],
    lints: ['weak-prng', 'block-timestamp'], look: (e) => e.flags.includes('timestamp') || e.flags.includes('blockData') },
  { id: 'ether', title: 'Ether', looking: 'take or send ether',
    ask: ['Can ether that comes in always get out?', 'Is ether that arrives without a call accounted for?', 'Is msg.value counted once?'],
    lints: ['locked-ether', 'msg-value-loop', 'arbitrary-send-eth'], look: (e) => e.mutability === 'payable' || e.calls.some((c) => c.value) },
  { id: 'ordering', title: 'Transaction order', 
    ask: ['What does someone gain who sees a transaction before it is mined?', 'Are there limits on price, amount or time that the user sets?', 'Can an approval be spent twice when it is changed?'],
    lints: [] },
  { id: 'privileges', title: 'Privileged roles', looking: 'are reserved for some accounts',
    ask: ['What is the worst the owner can do, and are users told?', 'What happens when a key is lost or stolen?', 'Are there delays or limits on powerful actions?'],
    lints: ['missing-zero-check', 'missing-events-arithmetic'], look: (e) => changes(e) && !open(e) },
  { id: 'assembly', title: 'Assembly', looking: 'contain assembly, of which this view shows only calls and storage writes',
    ask: ['Is memory used without overwriting Solidity’s own?', 'Are storage slots computed correctly?', 'Is every result checked that Solidity would have checked?'],
    lints: ['return-bomb', 'incorrect-shift'], look: (e) => e.flags.includes('assembly') },
]

export interface Evidence { scanned: Scanned[]; places: { contract: string; entry: Entry }[] }
const inScope = (scope: Set<string>, file: string | null) => !!file && [...scope].some((id) => id.startsWith(`${file}:`))

export function evidence(check: Check, audit: Audit, surface: Surface[] | undefined, scan: Scanned[] | undefined): Evidence {
  const scope = new Set(audit.scope)
  return {
    scanned: (scan ?? []).filter((f) => inScope(scope, f.file) && f.sources.some((s) => check.lints.includes(classOf(s.id)) || check.lints.includes(s.id))),
    places: check.look ? (surface ?? []).filter((c) => scope.has(c.id)).flatMap((c) => c.entries.filter(check.look!).map((entry) => ({ contract: c.name, entry }))) : [],
  }
}

// ---- one list with the scanners ----

export const originOf = (f: Pick<Scanned, 'tool' | 'id'>) => `${f.tool}: ${f.id}`

/** What the audit says about something a scanner reports. */
export interface Decision {
  issue: Issue
  /** The function is as it was when that was decided. If not, it has to be looked at again. */
  sure: boolean
}

/**
 * What the audit says about the things that scanners report, as far as they have been taken up there. The two are
 * matched by the code they are about, and never by the line alone: after an edit another finding of the same kind can
 * stand where the first one was, and would be taken for harmless because that one is.
 */
export function decisions(issues: Issue[], all: Scanned[]): Map<Scanned, Decision> {
  const out = new Map<Scanned, Decision>()
  let left = issues.filter((i) => i.origin)
  const match = (sure: boolean, alone: boolean, fits: (i: Issue, r: Report) => boolean) => {
    const pairs = left.map((i) => ({ i, found: all.filter((f) => !out.has(f) && (f.file ?? '') === i.file && f.sources.some((r) => originOf(r) === i.origin && fits(i, r))) }))
    for (const { i, found } of pairs) {
      const f = found.find((x) => !out.has(x))
      // Where several would do on either side, nobody can tell which is meant.
      if (f && !(alone && (found.length > 1 || pairs.some((p) => p.i !== i && p.found.includes(f))))) out.set(f, { issue: i, sure })
    }
    const taken = new Set([...out.values()].map((d) => d.issue))
    left = left.filter((i) => !taken.has(i))
  }
  const same = (...keys: (keyof Anchor)[]) => (i: Issue, r: Report) => !!i.anchor && !!r.anchor && keys.every((k) => i.anchor![k] === r.anchor![k])
  match(true, false, same('in', 'of', 'code', 'nth', 'at'))
  // The function has changed since. It is most likely the same thing, but what was decided may no longer hold.
  match(false, false, same('in', 'code', 'nth', 'at'))
  match(false, false, same('in', 'code'))
  match(false, true, same('in'))
  // About the project as a whole.
  match(true, true, (i, r) => !i.file && !r.file)
  // Only the line was noted.
  match(false, false, (i, r) => !i.anchor && !!i.file && (r.line === i.line || !!r.lines?.includes(i.line)))
  match(false, true, (i) => !i.anchor && !!i.file)
  return out
}

/** Where the code of an issue is now. */
export interface Placed { /** Nothing if it is gone. */ line?: number; /** Its function is as it was. */ same: boolean }
/** `file` is what is there now, or null if it cannot be read. Nothing for an issue that names no line. */
export function placed(i: Pick<Issue, 'file' | 'line' | 'anchor'>, file: Places | null): Placed | undefined {
  if (!i.file || !i.line) return
  return i.anchor ? file?.find(i.anchor) ?? { same: false } : { line: i.line, same: false }
}

/** Why something that was called harmless, or accepted, has to be looked at again. */
export function outdated(i: Issue, at: Placed | undefined): string | undefined {
  if ((i.status !== 'rejected' && i.status !== 'accepted') || !at || at.same) return
  const was = i.status === 'rejected' ? 'set aside' : 'accepted'
  if (!i.anchor) return `Only the line was noted when this was ${was}. Look whether that is still the code that was meant.`
  const where = i.anchor.in ? `\`${i.anchor.in}\`` : i.file
  if (at.line) return `${where} has changed since this was ${was}. Look whether it still holds.`
  return `The code that was ${was} is no longer there. ${i.status === 'rejected' ? 'If nothing has taken its place, delete this.' : 'If that removed the risk, set the status to Fixed.'}`
}

/** Why a note or a question has to be looked at again. */
export function strayed(r: Remark, at: Placed | undefined): string | undefined {
  if (!at || at.same) return
  return at.line ? `${r.anchor?.in ? `\`${r.anchor.in}\`` : 'This code'} has changed since this was written.` : 'The code that this is about is no longer there.'
}

const RISK = ['high', 'medium', 'low']
/** What nobody has decided on, or only before the code changed. Everything is in one of the two lists, and only in one. */
export interface Undecided {
  /** Risks in scope that scanners report, worst first. */
  reported: Scanned[]
  /** Called harmless, and not reported now: nobody has scanned yet, or it was written by hand. */
  changed: Issue[]
  /** Risks in scope that the project keeps scanners from reporting, and that are not in the audit. */
  silenced: Scanned[]
  /** All that is in the audit already. */
  known: Map<Scanned, Decision>
}
/** What a tool would report about the scope, if the project let it. */
export const silencedOf = (tool: string, audit: Audit, all: Scanned[] = []) => all.filter((f) => f.sources.some((s) => s.tool === tool && s.silenced) && inScope(new Set(audit.scope), f.file)).length
export function undecided(audit: Audit, all: Scanned[] = [], places: Record<string, Placed> = {}): Undecided {
  const scope = new Set(audit.scope), known = decisions(audit.issues, all)
  const holds = (d?: Decision) => !!d && (d.sure || d.issue.status !== 'rejected')
  const open = all
    .filter((f) => RISK.includes(f.severity) && (!scope.size || inScope(scope, f.file)) && !holds(known.get(f)))
    .sort((a, b) => RISK.indexOf(a.severity) - RISK.indexOf(b.severity))
  const silenced = open.filter((f) => f.silenced && !known.get(f)), reported = open.filter((f) => !silenced.includes(f))
  const shown = new Set(reported.map((f) => known.get(f)?.issue))
  return { reported, silenced, known, changed: audit.issues.filter((i) => i.status === 'rejected' && !shown.has(i) && !!outdated(i, places[i.id])) }
}

/** Rated as the scanner does, until somebody has thought about it. */
export const rating = (s: Scanned['severity']): Pick<Issue, 'impact' | 'likelihood'> =>
  s === 'high' || s === 'medium' || s === 'low' ? { impact: s, likelihood: 'medium' } : { impact: 'none', likelihood: 'medium' }

// ---- proofs ----

/** Has any file it ran against changed since, or gone? `now` may hold more files than those. */
export const stale = (run: ProofRun, now: Record<string, string> | undefined) => !!now && Object.entries(run.sources).some(([file, hash]) => now[file] !== hash)
export const inScopeHashes = (audit: Audit, all: Record<string, string>) => Object.fromEntries(Object.entries(all).filter(([f]) => inScope(new Set(audit.scope), f)))

/** What a run of the proof says about the flaw. Nothing if the test did not get far enough, or passed without having tested anything. */
export function outcome(p: Proof, t: Test | undefined): Pick<ProofRun, 'reproduced' | 'reason'> {
  const none = (reason: string) => ({ reproduced: null, reason })
  if (!t) return none(`Forge found no test ${p.contract}.${p.test} in ${p.path}.`)
  if (t.kind === 'setup') return none(`setUp failed: ${t.reason ?? 'no reason given'}`)
  if (t.status === 'Skipped') return none('The test skips itself. Write its steps, then remove vm.skip.')
  const u = untested(t)
  if (u?.nothing) return none(`${untestedText(u)} That says nothing about the flaw.`)
  const reason = t.reason ?? (u && untestedText(u))
  return { reproduced: (t.status === 'Success') === (p.shows === 'passes'), ...(reason ? { reason } : {}) }
}

/** Takes in a run, and keeps the one that showed the flaw once it no longer shows. */
export function ran({ last: was, before: old, ...p }: Proof, last: ProofRun): Proof {
  const before = last.reproduced ? undefined : was?.reproduced ? was : old
  return { ...p, last, ...(before && { before }) }
}

/** Does what the proof says fit the status? Returns what is wrong. */
export function mismatch(i: Issue, now?: Record<string, string>): string | undefined {
  const last = i.proof?.last
  if (i.status === 'fixed') {
    if (!i.proof) return 'Marked as fixed, but no test proves it.'
    if (!last) return 'Marked as fixed, but its proof has not been run.'
    if (last.reproduced === null) return 'Marked as fixed, but the last run of its proof had no result.'
    if (last.reproduced) return 'Marked as fixed, but the proof still shows the flaw.'
    if (stale(last, now)) return 'The source has changed since the fix was proven. Run the proof again.'
  }
  if (i.status === 'open' && last && last.reproduced === false) return 'The proof no longer shows the flaw. If it was fixed, set the status to Fixed.'
}

/** Where the test that proves an issue goes, next to the project's own, and what it is called. */
export function proofPlace(id: string, testDir: string) {
  const n = id.replace('-', ''), dir = `${testDir.replace(/\/+$/, '')}/audit`
  return { dir, path: `${dir}/${n}.t.sol`, contract: `${n}Proof`, test: `test_${n}` }
}
/** From that folder back to the project's top. */
const top = (dir: string) => '../'.repeat(dir.split('/').length)

export interface Base { name: string; file: string }

/** A test file to fill in. With a `base`, it starts from that test contract's set-up. */
export function template(i: Issue, testDir: string, contract?: Base, base?: Base): Proof & { code: string } {
  const { dir, ...place } = proofPlace(i.id, testDir)
  const up = top(dir)
  const title = i.title.replace(/[\s*/]+/g, ' ').trim()
  const from = (c: Base) => `import {${c.name}} from "${up}${c.file}";\n`
  return {
    path: place.path, contract: place.contract, test: place.test, shows: 'passes',
    code: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

${base ? from(base) : 'import {Test} from "forge-std/Test.sol";\n'}${contract && contract.name !== base?.name ? from(contract) : ''}
/// Proof of ${i.id}${title ? `: ${title}` : ''}.
/// It passes while the flaw exists, and fails once it is fixed.
contract ${place.contract} is ${base?.name ?? 'Test'} {
    function ${place.test}() public {
        vm.skip(true); // Remove this line when the steps below are written.
        // 1. ${base ? `${base.name}'s setUp has run. Add what else is needed.` : 'Set up the contract and the people involved.'}
        // 2. Do what an attacker would do.
        // 3. Assert the damage: what they gained, or what others lost.
    }
}
`,
  }
}

/**
 * The regression test of a counterexample (`regressionTest`), in a file of its own: it inherits the test
 * contract it was written for, and so needs no new random inputs.
 */
export function regressionProof(id: string, testDir: string, t: { contract: string; path: string; fn: string }, regression: string): Proof & { code: string } {
  const { dir, ...place } = proofPlace(id, testDir)
  const body = regression
    .replace(/^\/\/\/ Regression for .*\n/, '')
    .replace(/function test_regression_\w+\(\)/, `function ${place.test}()`)
    // An invariant may be external, which only a call from outside reaches.
    .replace(`\n    ${t.fn}();\n`, () => `\n    this.${t.fn}();\n`)
  return {
    path: place.path, contract: place.contract, test: place.test, shows: 'fails',
    code: `// SPDX-License-Identifier: MIT
pragma solidity >=0.8.0;

import {${t.contract}} from "${top(dir)}${t.path}";

/// Proof of ${id}: repeats the inputs with which ${t.contract}.${t.fn} failed.
contract ${place.contract} is ${t.contract} {
${body.replace(/^(?=.)/gm, '    ')}
}
`,
  }
}

/**
 * Test contracts whose set-up a new proof about `file` can start from: they have a `setUp` and use a
 * contract of that file, themselves or through what they inherit.
 */
export function bases(contracts: Contract[], edges: { from: string; to: string; kind: string }[], file: string, testDir: string): Base[] {
  const has = (c: Contract, name: string) => c.abi.some((x) => x.type === 'function' && x.name === name)
  const uses = (id: string, seen: Set<string>): boolean => {
    if (seen.has(id)) return false
    seen.add(id)
    return edges.some((e) => e.from === id && (e.to.startsWith(`${file}:`) || (e.kind === 'inherits' && uses(e.to, seen))))
  }
  return contracts
    .filter((c) => file && c.test && c.bytecode?.length > 2 && !c.source.endsWith('.s.sol') && !c.source.startsWith(`${proofPlace('', testDir).dir}/`) && has(c, 'IS_TEST') && has(c, 'setUp') && uses(`${c.source}:${c.name}`, new Set()))
    .map((c) => ({ name: c.name, file: c.source }))
}
