// The report: Markdown first, and the same text as a page that needs nothing else.
import { bySeverity, CHECKLIST, inScopeHashes, mismatch, outdated, SEVERITIES, severity, type Audit, type Issue, type Placed } from './audit-model'

export interface Context { sources: Record<string, string>; tools: string[]; /** Milliseconds. */ now: number; /** The code of each proof's file, or null where it cannot be read. */ proofs?: Record<string, string | null>; /** Where the code of each finding is now. */ places?: Record<string, Placed> }

export interface Facts {
  proofs: Record<string, string | null>
  forge: string | null
  settings: { solc: string[]; optimizer: boolean; optimizerRuns: number | null; viaIr: boolean; evmVersion: string | null; hardfork?: string | null } | null
  /** Tools that are not part of Foundry and were used. */
  others: { name: string; version: string | null }[]
}

const LONGEST = 200
const run = (s: string) => Math.max(0, ...(s.match(/`+/g) ?? []).map((t) => t.length))
/** As code within a line, whatever is in it. */
const inCode = (s: string) => {
  const text = s.replace(/[\r\n]+/g, ' '), ticks = '`'.repeat(run(text) + 1), space = ticks.length > 1 ? ' ' : ''
  return `${ticks}${space}${text}${space}${ticks}`
}

/** A file's text as a block that nothing in it can end: its fence is longer than any in the text. */
export function codeBlock(path: string, code: string): string[] {
  const lines = code.replace(/\r\n?/g, '\n').trimEnd().split('\n'), shown = lines.slice(0, LONGEST).join('\n')
  const fence = '`'.repeat(Math.max(3, run(shown) + 1)), more = lines.length - LONGEST
  return [`The file ${inCode(path)}:`, `${fence}solidity\n${shown}\n${fence}`, ...(more > 0 ? [`*Cut here: ${more} more line${more === 1 ? ' is' : 's are'} in the file.*`] : [])]
}

/** Ends a block of code that was left open, which would take what follows with it. */
export function closed(text: string): string {
  let open = ''
  for (const line of text.split(/\r\n?|\n/)) {
    const [, fence, rest] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? []
    if (!fence) continue
    if (!open) open = fence
    else if (fence.startsWith(open) && !rest.trim()) open = ''
  }
  return open ? `${text}\n${open}` : text
}

const NAMES: Record<string, string> = { slither: 'Slither', medusa: 'Medusa', echidna: 'Echidna' }

/** The versions and compiler settings the results depend on. */
export function versions({ forge, settings: s, others }: Omit<Facts, 'proofs'>): string[] {
  return [
    `forge ${forge ?? 'of unknown version'}`,
    s ? `Solidity compiler ${s.solc.join(', ') || 'of unknown version, as nothing is built'}, optimizer ${s.optimizer ? `on${s.optimizerRuns === null ? '' : ` (${s.optimizerRuns} runs)`}` : 'off'}, via_ir ${s.viaIr ? 'on' : 'off'}, EVM version ${s.evmVersion ?? 'the compiler’s default'}${s.hardfork ? `, run under the rules of ${s.hardfork}` : ''}` : 'The compiler settings could not be read.',
    ...others.map((t) => `${NAMES[t.name] ?? t.name} ${t.version ?? 'of unknown version'}`),
  ]
}

const WORD = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low', info: 'Informational' } as const
const STATUS = { open: 'Open', fixed: 'Fixed', accepted: 'Risk accepted', rejected: 'Not a flaw' } as const
const ANSWER = { todo: 'Not checked', ok: 'No problem found', issue: 'Problem found', na: 'Does not apply' } as const
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
/** Keeps text of one line inside its table cell or heading. */
const cell = (s: string) => s.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()

function proofLine(i: Issue, sources: Record<string, string>): string {
  const p = i.proof
  if (!p) return 'None.'
  const name = `\`${p.contract}.${p.test}\` in ${inCode(p.path)}`
  const how = p.shows === 'passes' ? 'passes while the flaw exists' : 'fails while the flaw exists'
  const last = !p.last || p.last.reproduced === null ? 'It has not been run successfully.' : `Last run on ${day(p.last.at)}: the flaw was ${p.last.reproduced ? 'reproduced' : 'no longer reproduced'}.`
  const wrong = mismatch(i, sources)
  return `${name}, which ${how}. ${last}${wrong ? ` **${wrong}**` : ''}`
}

/** What still keeps the report from being complete. `undecided` are things that scanners report, `changed` those set aside before their code changed. */
export function gaps(a: Audit, { sources, places = {}, undecided = 0, changed = 0, silenced = 0 }: { undecided?: number; changed?: number; silenced?: number } & Partial<Pick<Context, 'sources' | 'places'>> = {}): string[] {
  const real = a.issues.filter((i) => i.status !== 'rejected')
  const todo = CHECKLIST.filter((c) => (a.checklist[c.id]?.answer ?? 'todo') === 'todo').length
  return [
    !a.scope.length && 'No contract is in scope.',
    undecided > 0 && `${undecided} thing${undecided === 1 ? ' that scanners report is' : 's that scanners report are'} not decided on. Under Findings, add ${undecided === 1 ? 'it' : 'them'} or say that ${undecided === 1 ? 'it is' : 'they are'} no flaw.`,
    changed > 0 && `${changed} thing${changed === 1 ? ' was' : 's were'} set aside before the code changed. Under Findings, look whether that still holds.`,
    silenced > 0 && `The project keeps scanners from reporting ${silenced} risk${silenced === 1 ? '' : 's'} in scope, by its settings or by comments in the code. Security lists ${silenced === 1 ? 'it' : 'them'}.`,
    todo > 0 && `${todo} of ${CHECKLIST.length} checklist topics are not checked.`,
    ...real.filter((i) => !i.title.trim() || !i.description.trim()).map((i) => `${i.id} has no ${i.title.trim() ? 'description' : 'title'}.`),
    ...real.filter((i) => !i.proof && ['critical', 'high'].includes(severity(i)) && i.status !== 'fixed').map((i) => `${i.id} is ${WORD[severity(i)].toLowerCase()} and has no proof.`),
    ...real.flatMap((i) => [mismatch(i, sources), outdated(i, places[i.id])].filter(Boolean).map((m) => `${i.id}: ${m}`)),
  ].filter((x): x is string => !!x)
}

export function markdown(a: Audit, { sources, tools, now, proofs = {}, places = {} }: Context): string {
  const code = (i: Issue) => {
    const path = i.proof?.path
    if (!path || proofs[path] === undefined) return []
    const text = proofs[path]
    return text === null ? [`The file ${inCode(path)} could not be read.`] : codeBlock(path, text)
  }
  const real = bySeverity(a.issues.filter((i) => i.status !== 'rejected'))
  const line = (i: Issue) => places[i.id]?.line ?? i.line
  const files = inScopeHashes(a, sources)
  const out = [
    `# Security review: ${cell(a.title)}`,
    `Written ${day(now)}. Review started ${day(a.created)}.`,
    '## Summary',
    real.length ? `${real.length} finding${real.length === 1 ? '' : 's'}.` : 'No findings.',
    ['| Severity | Total | Open | Fixed | Risk accepted |', '|---|---|---|---|---|',
      ...SEVERITIES.map((s) => { const g = real.filter((i) => severity(i) === s); const n = (x: Issue['status']) => g.filter((i) => i.status === x).length; return `| ${WORD[s]} | ${g.length} | ${n('open')} | ${n('fixed')} | ${n('accepted')} |` })].join('\n'),
    '## Scope',
    a.scope.length ? a.scope.map((id) => `- \`${id}\``).join('\n') : 'No contracts were selected.',
    ...(Object.keys(files).length ? ['The review covers exactly these files. A changed file has another hash and was not reviewed.', ['| File | SHA-256 |', '|---|---|', ...Object.entries(files).map(([f, h]) => `| \`${f}\` | \`${h}\` |`)].join('\n')] : []),
    ...(a.notes.trim() ? ['## Notes and assumptions', closed(a.notes.trim())] : []),
    '## Findings',
    ...(real.length ? real.flatMap((i) => [
      `### ${i.id}: ${cell(i.title) || 'Untitled'}`,
      [`- **Severity:** ${WORD[severity(i)]}${i.impact === 'none' ? '' : ` (impact ${i.impact}, likelihood ${i.likelihood})`}`, `- **Status:** ${STATUS[i.status]}`, ...(i.file ? [`- **Where:** \`${i.file}${line(i) ? `:${line(i)}` : ''}\``] : [])].join('\n'),
      ...(outdated(i, places[i.id]) ? [`**${outdated(i, places[i.id])}**`] : []),
      closed(i.description.trim()) || '*No description.*',
      ...(i.recommendation.trim() ? [`**Recommendation.** ${closed(i.recommendation.trim())}`] : []),
      `**Proof.** ${proofLine(i, sources)}`,
      ...code(i),
    ]) : ['None.']),
    '## What was checked',
    ['| Topic | Result | Notes |', '|---|---|---|', ...CHECKLIST.map((c) => { const x = a.checklist[c.id]; return `| ${c.title} | ${ANSWER[x?.answer ?? 'todo']} | ${cell(x?.note ?? '')} |` })].join('\n'),
    ...(tools.length ? ['## Tools', tools.map((t) => `- ${t}`).join('\n')] : []),
    '## Limits of this review',
    'A review finds flaws; it cannot show that there are none. It covers the files above as they were, not later changes, the compiler, other contracts they call, or the keys of privileged accounts.',
  ]
  return `${out.join('\n\n')}\n`
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
/** `body` has to be sanitised already. */
export const page = (title: string, body: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Security review: ${escape(title)}</title>
<style>
body { font: 15px/1.6 system-ui, sans-serif; color: #1b1f27; max-width: 860px; margin: 40px auto; padding: 0 24px; }
h1 { font-size: 28px; } h2 { margin-top: 40px; border-bottom: 1px solid #d5d9e0; padding-bottom: 6px; } h3 { margin-top: 32px; }
code { font: 13px ui-monospace, monospace; background: #f1f3f6; padding: 1px 4px; border-radius: 3px; overflow-wrap: anywhere; }
pre { background: #f1f3f6; padding: 12px; border-radius: 6px; overflow-x: auto; } pre code { background: none; padding: 0; overflow-wrap: normal; }
table { border-collapse: collapse; width: 100%; } th, td { border: 1px solid #d5d9e0; padding: 6px 10px; text-align: left; vertical-align: top; }
@media print { body { margin: 0; max-width: none; } h3 { break-after: avoid; } tr { break-inside: avoid; } }
</style>
</head>
<body>
${body}
</body>
</html>
`
