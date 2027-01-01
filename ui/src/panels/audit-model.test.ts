import { describe, expect, it } from 'vitest'
import { keep, since } from './audit-changes'
import { closed, codeBlock, gaps, markdown, progress, versions } from './audit-report'
import type { Severity as Reported } from './sec-merge'
import { places, units } from '../lib/solidity'
import type { Test } from './tests-model'
import { bases, bySeverity, CHECKLIST, create, decisions, evidence, mismatch, nextId, nextRemark, open, outcome, outdated, parse, placed, print, ran, rating, readState, regressionProof, severity, silencedOf, strayed, template, undecided, type Entry, type Issue, type ProofRun, type Remark, type Surface } from './audit-model'

const issue = (o: Partial<Issue> = {}): Issue => ({ id: 'F-01', title: 'Bank can be drained', impact: 'high', likelihood: 'high', status: 'open', file: 'src/A.sol', line: 3, description: 'd', recommendation: 'r', ...o })
const entry = (o: Partial<Entry> = {}): Entry => ({ signature: 'f()', kind: 'function', mutability: 'nonpayable', file: 'src/A.sol', line: 1, declaredIn: 'A', modifiers: [], guards: [], writes: [], lateWrites: [], calls: [], flags: [], reach: [], ...o })

describe('audit file', () => {
  it('survives writing and reading', () => {
    const a = { ...create('Bank', 5), scope: ['src/A.sol:A'], checklist: { access: { answer: 'ok' as const, note: 'n' } }, issues: [issue({ anchor: { in: 'A.f()', of: 'ab', code: 'x=1;', nth: 0, at: 2 }, proof: { path: 'test/audit/F01.t.sol', contract: 'F01Proof', test: 'test_F01', shows: 'passes', last: { reproduced: true, at: 9, sources: { 'src/A.sol': 'ab' } } } })] }
    expect(parse(print(a))).toEqual(a)
  })
  it('has another number once it holds what version 0.1.0 would lose', () => {
    const plain = create('Bank', 5), version = (o: object) => JSON.parse(print({ ...plain, ...o })).version
    const remark: Remark = { id: 'N-1', kind: 'question', text: 'why?', file: 'src/A.sol', line: 3, answer: 'so' }
    expect([version({}), version({ commit: 'abc' }), version({ remarks: [remark] }), version({ read: { 'src/A.sol:A.f()': 'ab' } })]).toEqual([1, 2, 2, 2])
    const all = { ...plain, commit: 'abc', remarks: [remark, { ...remark, id: 'N-3', kind: 'note' as const, answer: undefined }], read: { 'src/A.sol:A.f()': 'ab' } }
    expect(parse(print(all))).toEqual(all)
    expect(parse(print(plain))).toEqual(plain)
    expect([nextRemark([]), nextRemark(all.remarks)]).toEqual(['N-1', 'N-4'])
    const but = (f: (d: any) => void) => { const d = JSON.parse(print(all)); f(d); return () => parse(JSON.stringify(d)) }
    expect(but((d) => (d.remarks[0].file = '../x'))).toThrow('remarks[0].file is not a path inside')
    expect(but((d) => (d.remarks[1].id = 'N-1'))).toThrow('used twice')
    expect(but((d) => (d.remarks[0].kind = 'x'))).toThrow('remarks[0].kind is "x"')
    expect(but((d) => (d.read.x = 1))).toThrow('read is not text')
  })
  it('refuses what is not one, and says where', () => {
    const base = JSON.parse(print({ ...create('x', 1), issues: [issue()] }))
    const but = (f: (d: any) => void) => { const d = structuredClone(base); f(d); return () => parse(JSON.stringify(d)) }
    expect(() => parse('{')).toThrow('not valid JSON')
    expect(but((d) => (d.version = 3))).toThrow('version 3')
    expect(but((d) => (d.issues[0].status = 'gone'))).toThrow('issues[0].status is "gone"')
    expect(but((d) => d.issues.push(d.issues[0]))).toThrow('used twice')
    for (const file of ['/etc/passwd', '../x.sol', 'src/../../x', 'a\nb']) expect(but((d) => (d.issues[0].file = file)), file).toThrow('not a path inside')
    expect(but((d) => (d.issues[0].proof = { path: 'a', contract: 'A|B', test: 't', shows: 'passes' }))).toThrow('not a name')
    expect(but((d) => (d.issues[0].anchor = { in: 'A', of: 'b', code: 'c', nth: -1, at: 0 }))).toThrow('issues[0].anchor.nth is not a number')
    // Unknown fields of a later version are dropped rather than trusted.
    expect(but((d) => (d.issues[0].html = '<b>'))()).not.toHaveProperty('issues.0.html')
  })
})

describe('findings', () => {
  it('rates impact against likelihood', () => {
    expect([['high', 'high'], ['high', 'low'], ['medium', 'medium'], ['low', 'high'], ['low', 'low'], ['none', 'high']].map(([impact, likelihood]) => severity({ impact, likelihood } as Issue))).toEqual(['critical', 'medium', 'medium', 'medium', 'low', 'info'])
    expect(bySeverity([issue({ id: 'F-10', impact: 'low' }), issue({ id: 'F-2' }), issue({ id: 'F-11' })]).map((i) => i.id)).toEqual(['F-2', 'F-11', 'F-10'])
  })
  it('never gives an id twice', () => {
    expect([nextId([]), nextId([issue({ id: 'F-09' })]), nextId([issue()], ['F-12'])]).toEqual(['F-01', 'F-10', 'F-13'])
  })
  it('knows what a test result means for a flaw', () => {
    const said = (shows: 'passes' | 'fails', t?: Partial<Test>) => outcome({ path: 'test/P.t.sol', contract: 'P', test: 'test_P', shows }, t && { kind: 'unit', status: 'Success', ...t } as Test)
    expect([said('passes', {}), said('passes', { status: 'Failure' }), said('fails', { status: 'Failure' }), said('fails', {})].map((o) => o.reproduced)).toEqual([true, false, true, false])
    expect(said('fails', { status: 'Failure', reason: '3 != 4' })).toEqual({ reproduced: true, reason: '3 != 4' })
    expect([said('passes', { status: 'Skipped' }), said('passes', { kind: 'setup', status: 'Failure' }), said('passes')].map((o) => o.reproduced)).toEqual([null, null, null])
    // A rule that holds as every call reverts is no sign of a fix.
    const metrics = (reverts: number) => ({ 'src/V.sol:V.put': { calls: 9, reverts, discards: 0 }, 'src/V.sol:V.take': { calls: 9, reverts: 9, discards: 0 } })
    const rule = { kind: 'invariant' as const, calls: 18 }
    expect(said('fails', { ...rule, reverts: 18, metrics: metrics(9) })).toEqual({ reproduced: null, reason: 'Each of the 18 calls reverted, so nothing was tested. That says nothing about the flaw.' })
    expect(said('fails', { ...rule, reverts: 9, metrics: metrics(0) })).toEqual({ reproduced: false, reason: 'No call of V.take succeeded, so what it does was not tested.' })
  })
  it('does not take a status on trust', () => {
    const proof = (reproduced: boolean | null) => ({ path: 'p', contract: 'C', test: 't', shows: 'passes' as const, last: { reproduced, at: 1, sources: { a: '1' } } })
    expect(mismatch(issue({ status: 'fixed' }))).toMatch(/no test/)
    expect(mismatch(issue({ status: 'fixed', proof: proof(true) }))).toMatch(/still shows/)
    expect(mismatch(issue({ status: 'fixed', proof: proof(null) }))).toMatch(/no result/)
    expect(mismatch(issue({ status: 'fixed', proof: proof(false) }), { a: '2' })).toMatch(/changed since/)
    expect(mismatch(issue({ status: 'fixed', proof: proof(false) }), { a: '1', other: '9' })).toBeUndefined()
    expect(mismatch(issue({ status: 'fixed', proof: proof(false) }), { other: '9' })).toMatch(/changed since/)
    expect(mismatch(issue({ proof: proof(false) }), { a: '1' })).toMatch(/no longer/)
  })
  it('keeps the run that showed the flaw', () => {
    const run = (at: number, reproduced: boolean | null): ProofRun => ({ at, reproduced, sources: {} })
    const proof = { path: 'p', contract: 'C', test: 't', shows: 'passes' as const }
    const after = (...runs: ProofRun[]) => { const p = runs.reduce((p, r) => ran(p, r), proof as Issue['proof'] & {}); return [p.before?.at, p.last?.at] }
    expect(after(run(1, true))).toEqual([undefined, 1])
    expect(after(run(1, true), run(2, false))).toEqual([1, 2])
    // A run without a result says nothing, and neither does a second one after the fix.
    expect(after(run(1, true), run(2, null), run(3, false), run(4, false))).toEqual([1, 4])
    expect(after(run(1, true), run(2, false), run(3, true))).toEqual([undefined, 3])
    expect(after(run(1, false))).toEqual([undefined, 1])
  })
  it('knows when a note, and a mark as read, no longer hold', () => {
    const code = 'contract A {\n  function f() external {\n    a = 1;\n  }\n}', now = (t: string, n: Remark) => strayed(n, placed(n, places(t)))
    const note: Remark = { id: 'N-1', kind: 'note', text: '', file: 'src/A.sol', line: 3, anchor: places(code).anchor(3) }
    expect(now(`\n${code}`, note)).toBeUndefined()
    expect(now(code.replace('a = 1;', 'a = 1;\n b = 2;'), note)).toBe('`A.f()` has changed since this was written.')
    expect(now('contract A {}', note)).toMatch(/no longer there/)
    const of = (t: string) => units(t).find((u) => u.id === 'A.f()')!.of
    const read = { k: of(code) }
    expect([readState(read, 'k', of(`// more\n${code}`)), readState(read, 'k', of(code.replace('1', '2'))), readState(read, 'x', 'y')]).toEqual(['read', 'changed', 'unread'])
  })
  it('writes a proof to fill in', () => {
    const t = template(issue({ title: 'Ends */ here\nand there' }), 'test', { name: 'Bank', file: 'src/a/Bank.sol' })
    expect([t.path, t.contract, t.test]).toEqual(['test/audit/F01.t.sol', 'F01Proof', 'test_F01'])
    expect(t.code).toContain('import {Bank} from "../../src/a/Bank.sol";')
    expect(t.code).toContain('/// Proof of F-01: Ends here and there.')
  })
  it('starts a proof from a test contract’s set-up', () => {
    const t = template(issue(), 'test', { name: 'Bank', file: 'src/Bank.sol' }, { name: 'BankTest', file: 'test/Bank.t.sol' })
    expect(t.code).toContain('import {BankTest} from "../../test/Bank.t.sol";\nimport {Bank} from "../../src/Bank.sol";')
    expect(t.code).toContain('contract F01Proof is BankTest {')
    expect(t.code).not.toContain('forge-std')
  })
  it('offers the set-up of test contracts that use the file, also through what they inherit', () => {
    const fn = (name: string) => ({ type: 'function' as const, name, inputs: [], outputs: [], stateMutability: 'nonpayable' as const })
    const c = (name: string, source: string, abi = [fn('IS_TEST'), fn('setUp')]) => ({ name, source, test: true, abi, bytecode: '0x60' as const, deployedBytecode: '0x60' as const, sourceMap: '', immutables: null })
    const all = [c('Direct', 'test/A.t.sol'), c('Child', 'test/B.t.sol'), c('Other', 'test/C.t.sol'), c('NoSetUp', 'test/D.t.sol', [fn('IS_TEST')]), c('F01Proof', 'test/audit/F01.t.sol')]
    const edge = (from: string, to: string, kind = 'creates') => ({ from, to, kind })
    const edges = [edge('test/A.t.sol:Direct', 'src/Bank.sol:Bank'), edge('test/B.t.sol:Child', 'test/A.t.sol:Direct', 'inherits'), edge('test/C.t.sol:Other', 'test/A.t.sol:Direct', 'references'), edge('test/D.t.sol:NoSetUp', 'src/Bank.sol:Bank'), edge('test/audit/F01.t.sol:F01Proof', 'src/Bank.sol:Bank')]
    expect(bases(all, edges, 'src/Bank.sol', 'test').map((b) => b.name)).toEqual(['Direct', 'Child'])
    expect(bases(all, edges, '', 'test')).toEqual([])
  })
  it('makes a regression test into a proof of its own', () => {
    const t = regressionProof('F-02', 'test', { contract: 'BankTest', path: 'test/Bank.t.sol', fn: 'invariant_Solvent' }, '/// Regression for BankTest.invariant_Solvent(). Paste into BankTest (test/Bank.t.sol).\n/// Failure: broke\nfunction test_regression_invariant_Solvent() public {\n    bool ok;\n    invariant_Solvent();\n}')
    expect([t.path, t.contract, t.test, t.shows]).toEqual(['test/audit/F02.t.sol', 'F02Proof', 'test_F02', 'fails'])
    expect(t.code).toContain('import {BankTest} from "../../test/Bank.t.sol";')
    expect(t.code).toContain('contract F02Proof is BankTest {\n    /// Failure: broke\n    function test_F02() public {\n        bool ok;\n        this.invariant_Solvent();\n    }\n}')
  })
})

it('gathers evidence for contracts in scope only', () => {
  const surface: Surface[] = ['A', 'B'].map((name) => ({ id: `src/${name}.sol:${name}`, name, file: `src/${name}.sol`, line: 1, kind: 'contract', lines: 9, entries: [
    entry({ signature: 'open()', writes: [{ name: 'x', file: 'src/A.sol', line: 2 }] }), entry({ signature: 'late()', lateWrites: ['x'], guards: [{ text: 'msg.sender == owner', how: 'caller' }] }), entry({ signature: 'look()', mutability: 'view' }),
  ] }))
  const lint = (file: string, id: string) => ({ tool: 'forge lint', severity: 'high' as const, id, message: '', help: null, file, line: 1, column: 1 })
  const scan = [lint('src/A.sol', 'reentrancy-eth'), lint('src/B.sol', 'reentrancy-eth'), lint('src/A.sol', 'tx-origin')].map((f) => ({ ...f, sources: [f] }))
  const audit = { ...create('x', 1), scope: ['src/A.sol:A'] }
  const of = (id: string) => { const e = evidence(CHECKLIST.find((c) => c.id === id)!, audit, surface, scan); return [e.scanned.length, e.places.map((p) => `${p.contract}.${p.entry.signature}`)] }
  expect([of('reentrancy'), of('access'), of('origin'), of('ordering')]).toEqual([[1, ['A.late()']], [0, ['A.open()']], [1, []], [0, []]])
})

it('takes only a real restriction for one', () => {
  const by = (...how: Entry['guards'][number]['how'][]) => open(entry({ guards: how.map((how) => ({ text: 't', how })) }))
  expect([by(), by('own'), by('partly'), by('caller'), by('origin'), by('own', 'caller')]).toEqual([true, true, true, false, false, false])
  expect(open(entry({ mutability: 'view' }))).toBe(false)
})

it('has one well-formed entry for each class of flaw', () => {
  expect(new Set(CHECKLIST.map((c) => c.id)).size).toBe(CHECKLIST.length)
  for (const c of CHECKLIST) expect(!!c.look === !!c.looking && c.ask.length > 1, c.id).toBe(true)
})

describe('one list with the scanners', () => {
  const report = (id: string, line: number, severity: Reported = 'high', file = 'src/A.sol', tool = 'forge lint', lines?: number[]) => ({ tool, severity, id, message: id, help: null, file, line, column: 1, lines })
  const one = (...sources: ReturnType<typeof report>[]) => ({ ...sources[0], sources })
  const both = one(report('reentrancy-eth', 19), report('reentrancy-eth', 21, 'high', 'src/A.sol', 'slither', [19, 21]))
  const lint = one(report('tx-origin', 11, 'medium'))

  it('keeps what the project silences apart, until it is in the audit', () => {
    const quiet = { ...lint, silenced: true, sources: lint.sources.map((s) => ({ ...s, silenced: true })) }
    const style = { ...quiet, severity: 'info' as const }, other = { ...quiet, file: 'src/B.sol' }
    const audit = { ...create('x', 1), scope: ['src/A.sol:A'] }, all = [both, quiet, style, other]
    const u = undecided(audit, all)
    expect([u.reported, u.silenced]).toEqual([[both], [quiet]])
    expect([silencedOf('forge lint', audit, all), silencedOf('slither', audit, all)]).toEqual([2, 0])
    const taken = { ...audit, issues: [issue({ file: 'src/A.sol', line: 11, origin: 'forge lint: tx-origin', status: 'open' })] }
    expect(undecided(taken, [quiet]).silenced).toEqual([])
  })

  /** What a linter finds in `text`: every cast to a smaller type. */
  const BANK = `contract Bank {
    uint256 total;
    function take(uint256 amount) external {
        require(amount < 100, "too much");
        total -= uint128(amount);
    }
    function give(uint256 amount) external {
        total += uint128(amount);
    }
    function both(uint256 a, uint256 b) external {
        total += uint128(a) + uint128(b);
    }
}
`
  const scan = (text: string, tool = 'forge lint', id = 'unsafe-typecast') => {
    const at = places(text)
    return text.split('\n').flatMap((l, k) => [...l.matchAll(/uint(?:128|64)\(/g)].map((m) => {
      const r = { tool, severity: 'medium' as const, id, message: l.trim(), help: null, file: 'src/Bank.sol', line: k + 1, column: m.index + 1, anchor: at.anchor(k + 1, m.index + 1) }
      return { ...r, sources: [r] }
    }))
  }
  type Found = ReturnType<typeof scan>[number]
  const decide = (f: Found, o: Partial<Issue> = {}) => issue({ status: 'rejected', file: f.file, line: f.line, origin: `${f.tool}: ${f.id}`, anchor: f.anchor, ...o })
  /** For each finding the issue it is known as; `?` if that has to be looked at again. */
  const told = (issues: Issue[], all: Found[]) => { const known = decisions(issues, all); return all.map((f) => { const d = known.get(f); return d ? d.issue.id + (d.sure ? '' : '?') : '' }) }
  const first = scan(BANK), take = decide(first[0]), LAST = { a: '        total -= uint128(amount);\n', fn: '    function take(uint256 amount) external {\n        require(amount < 100, "too much");\n        total -= uint128(amount);\n    }\n' }

  it('keeps a decision with its code, wherever that moves', () => {
    expect(told([take], first)).toEqual(['F-01', '', '', ''])
    expect(told([take], scan(`\n\n// more\n${BANK}`))).toEqual(['F-01', '', '', ''])
    expect(told([take], scan(BANK.replace(LAST.fn, '').replace('    function both', `${LAST.fn}    function both`)))).toEqual(['', 'F-01', '', ''])
  })

  it('never passes it to another finding that has come to stand on its line', () => {
    // Three lines less above: the cast in `give` is now where that in `take` was.
    const fewer = BANK.replace('    uint256 total;\n', '').replace('        require(amount < 100, "too much");\n', '').replace(LAST.a, '')
    expect(scan(fewer)[0].line).toBe(5)
    expect(first[0].line).toBe(5)
    expect(told([take], scan(fewer))).toEqual(['', '', ''])
    // And when it is the only one left of its kind.
    const only = 'contract Bank {\n    uint256 total;\n\n    function give(uint256 amount) external {\n        total += uint128(amount);\n    }\n}\n'
    expect(scan(only)[0].line).toBe(5)
    expect(told([take], scan(only))).toEqual([''])
    expect(undecided({ ...create('x', 1), issues: [take] }, scan(only)).reported).toHaveLength(1)
  })

  it('asks again when the function has changed, also elsewhere than in that line', () => {
    const unchecked = scan(BANK.replace('        require(amount < 100, "too much");\n', ''))
    expect(told([take], unchecked)).toEqual(['F-01?', '', '', ''])
    expect(undecided({ ...create('x', 1), issues: [take] }, unchecked).reported).toHaveLength(4)
    expect(told([take], scan(BANK.replace('total -= uint128(amount)', 'total -= uint64(amount)')))).toEqual(['F-01?', '', '', ''])
    // What is open anyway is not listed twice.
    expect(undecided({ ...create('x', 1), issues: [decide(first[0], { status: 'open' })] }, unchecked).reported).toHaveLength(3)
  })

  it('loses nothing between its two lists', () => {
    const files = (text: string, issues: Issue[]) => Object.fromEntries(issues.flatMap((i) => { const at = placed(i, places(text)); return at ? [[i.id, at]] : [] }))
    const of = (text: string, all: Found[] | undefined, issues = [take]) => { const u = undecided({ ...create('x', 1), issues }, all, files(text, issues)); return [u.reported.map((f) => f.line), u.changed.map((i) => i.id)] }
    expect(of(BANK, first)).toEqual([[8, 11, 11], []])
    expect(of(BANK, undefined)).toEqual([[], []])
    // The one set aside is gone, and another like it is in the same function. It is not harmless because the first was.
    const two = BANK.replace(LAST.a, `${LAST.a}        total -= uint128(amount * 2);\n`), gone = two.replace(LAST.a, '')
    const aside = decide(scan(two)[0])
    expect(of(gone, scan(gone), [aside])).toEqual([[5, 8, 11, 11], []])
    // Without a scan, the audit itself says that its code has changed or gone.
    const unchecked = BANK.replace('        require(amount < 100, "too much");\n', '')
    expect(of(unchecked, undefined)).toEqual([[], ['F-01']])
    expect(of('contract Bank {}', undefined)).toEqual([[], ['F-01']])
    // Scanned before the change, and not since.
    expect(of(unchecked, first)).toEqual([[8, 11, 11], ['F-01']])
  })

  it('tells apart two on one line, and two alike lines in one function', () => {
    expect(told([decide(first[3])], first)).toEqual(['', '', '', 'F-01'])
    const twice = scan(BANK.replace(LAST.a, LAST.a + LAST.a))
    expect(told([decide(twice[1])], scan(`\n${BANK.replace(LAST.a, LAST.a + LAST.a)}`))).toEqual(['', 'F-01', '', '', ''])
  })

  it('knows it by either tool, and does not mix up kinds, files and projects', () => {
    const slither = scan(BANK, 'slither')[0], both = { ...first[0], sources: [first[0].sources[0], slither.sources[0]] }
    const of = (o: Partial<Issue>) => decisions([decide(first[0], o)], [both]).get(both)?.issue.id
    expect([of({}), of({ origin: 'slither: unsafe-typecast' }), of({ origin: 'forge lint: tx-origin' }), of({ file: 'src/B.sol' }), of({ origin: undefined })]).toEqual(['F-01', 'F-01', undefined, undefined, undefined])
    const whole = (id: string) => one({ ...report(id, 0), file: null as never, line: null as never })
    const version = whole('solc-version'), about = issue({ file: '', line: 0, origin: 'forge lint: solc-version', status: 'rejected' })
    expect(decisions([about], [version, whole('pragma')]).get(version)).toEqual({ issue: about, sure: true })
  })

  it('does not rely on what version 0.1.0 noted, which was only the line', () => {
    const old = decide(first[1], { anchor: undefined })
    expect(told([old], first)).toEqual(['', 'F-01?', '', ''])
    expect(outdated(old, placed(old, places(BANK)))).toMatch(/^Only the line was noted/)
    expect(undecided({ ...create('x', 1), issues: [old] }, first).reported).toHaveLength(4)
    const moved = [issue({ file: 'src/A.sol', origin: 'forge lint: tx-origin', line: 90 })]
    expect(decisions(moved, [both, lint]).get(lint)).toMatchObject({ sure: false })
    const twin = one(report('tx-origin', 40, 'medium'))
    expect(decisions(moved, [lint, twin]).size).toBe(0)
  })

  it('says why a decision has to be looked at again', () => {
    const at = (text: string, o: Partial<Issue> = {}) => { const i = decide(first[0], o); return outdated(i, placed(i, places(text))) }
    expect(at(BANK)).toBeUndefined()
    expect(at(BANK.replace('100', '1000'))).toBe('`Bank.take(uint256)` has changed since this was set aside. Look whether it still holds.')
    expect(at(BANK.replace('100', '1000'), { status: 'accepted' })).toMatch(/since this was accepted/)
    expect(at(BANK.replace('100', '1000'), { status: 'open' })).toBeUndefined()
    expect(at('contract Bank {}')).toMatch(/is no longer there/)
    expect(placed(take, null)).toEqual({ same: false })
    expect(placed(issue({ file: 'src/A.sol', line: 0 }), places(BANK))).toBeUndefined()
  })

  it('lists risks in scope that nobody has decided on, worst first', () => {
    const all = [lint, both, one(report('custom-errors', 3, 'gas')), one(report('weak-prng', 5, 'high', 'src/B.sol'))]
    const of = (o: object) => undecided({ ...create('x', 1), ...o }, all).reported.map((f) => f.id)
    expect(of({})).toEqual(['reentrancy-eth', 'weak-prng', 'tx-origin'])
    expect(of({ scope: ['src/A.sol:A'] })).toEqual(['reentrancy-eth', 'tx-origin'])
    expect(undecided(create('x', 1)).reported).toEqual([])
    expect(gaps(create('x', 1), { undecided: 2 }).join()).toMatch(/2 things that scanners report are not decided/)
    expect(gaps(create('x', 1)).join()).not.toMatch(/scanners/)
    expect(gaps(create('x', 1), { silenced: 1 }).join()).toMatch(/keeps scanners from reporting 1 risk in scope.*Security lists it/)
  })

  it('says in the report where the code is now, and when an accepted risk is no longer the same', () => {
    const accepted = decide(first[0], { status: 'accepted', title: 'Cast' }), now = BANK.replace('100', '1000').replace('contract', '\n\ncontract')
    const md = markdown({ ...create('x', 1), issues: [accepted] }, { sources: {}, tools: [], now: 0, places: { 'F-01': placed(accepted, places(now))! } })
    expect(md).toContain('- **Where:** `src/Bank.sol:7`')
    expect(md).toContain('**`Bank.take(uint256)` has changed since this was accepted.')
    expect(gaps({ ...create('x', 1), issues: [accepted] }, { places: { 'F-01': { line: 7, same: false } } }).join()).toMatch(/F-01: `Bank\.take\(uint256\)` has changed since this was accepted/)
  })

  it('starts with the severity the scanner gave', () => {
    expect((['high', 'medium', 'low', 'info', 'gas'] as const).map((s) => severity(rating(s)))).toEqual(['high', 'medium', 'low', 'info', 'info'])
  })
})

describe('the report', () => {
  const proof = { path: 'test/audit/F01.t.sol', contract: 'F01Proof', test: 'test_F01', shows: 'fails' as const }
  const audit = (o: Partial<Issue> = {}) => ({ ...create('x', 1), issues: [issue({ proof, ...o })] })
  const written = (a: ReturnType<typeof audit>, code: string | null) => markdown(a, { sources: {}, tools: [], now: 0, proofs: { [proof.path]: code } })

  it('holds the code of a proof in a block that the code cannot end', () => {
    const code = 'contract A {}\n```\n<img src=x>\n````\n'
    expect(written(audit(), code)).toContain('The file `test/audit/F01.t.sol`:\n\n`````solidity\ncontract A {}\n```\n<img src=x>\n````\n`````\n\n')
    expect(written(audit(), null)).toContain('The file `test/audit/F01.t.sol` could not be read.')
    expect(codeBlock('a`b.sol', 'x')[0]).toBe('The file `` a`b.sol ``:')
  })
  it('cuts a long proof and says so', () => {
    const [, block, note] = codeBlock('p.sol', Array.from({ length: 203 }, (_, i) => `// ${i + 1}`).join('\n'))
    expect(block.endsWith('// 200\n```')).toBe(true)
    expect(note).toBe('*Cut here: 3 more lines are in the file.*')
  })
  it('ends a block left open above the proof', () => {
    expect(closed('see\n```\nx')).toBe('see\n```\nx\n```')
    expect(closed('~~~~\nx\n~~~')).toBe('~~~~\nx\n~~~\n~~~~')
    expect(closed('```js\nx\n```')).toBe('```js\nx\n```')
    expect(written(audit({ description: '```' }), 'x')).toContain('```\n```\n\n**Recommendation.**')
  })
  it('says what was read, what has changed and what the proofs showed', () => {
    const before = 'contract A {\n  uint256 n;\n  function f() external { n = 1; }\n  function g() external { n = 2; }\n}', texts = { 'src/A.sol': before.replace('n = 1', 'n = 3') }
    const of = (id: string) => units(before).find((u) => u.id === id)!.of
    const kept = { ...keep('v|1', { 'src/A.sol': before }, [], 0), contracts: { 'src/A.sol:A': { storage: [{ name: 'n', slot: '0', offset: 0, type: 'uint256' }], interface: ['function f()'] } } }
    const built = { ...since(kept, texts, []), storage: [{ contract: 'A', what: '`n` is gone from slot 0', danger: true }], callable: [{ contract: 'A', line: 'function f()', fate: 'gone' as const }] }
    const proven = issue({ status: 'fixed', anchor: places(before).anchor(3), proof: { path: 'test/P.t.sol', contract: 'P', test: 'test_P', shows: 'passes', before: { reproduced: true, at: 0, sources: {} }, last: { reproduced: false, at: 86_400_000, sources: {} } } })
    const a = { ...create('x', 0), commit: 'abc`1', scope: ['src/A.sol:A'], issues: [proven], read: { 'src/A.sol:A.f()': of('A.f()'), 'src/A.sol:A.g()': of('A.g()') } }
    expect(progress(a, texts)).toEqual({ all: 3, read: 1, changed: 1, unread: 1, unfound: [] })
    // One that nobody can look for is not passed over.
    const more = { ...a, scope: [...a.scope, '../shared/B.sol:B', 'src/A.sol:Gone'] }
    expect(progress(more, texts)).toMatchObject({ all: 3, unfound: ['../shared/B.sol:B', 'src/A.sol:Gone'] })
    expect(gaps(more, { texts }).join()).toContain('not in the sources of this project: ../shared/B.sol:B, src/A.sol:Gone.')
    expect(progress({ ...a, read: {} }, texts)).toBeUndefined()
    const text = markdown(a, { sources: {}, tools: [], now: 0, texts, since: built })
    expect(text).toContain('Version under review: `` abc`1 ``.')
    expect(text).toContain('1 of 3 functions, modifiers and declarations of the contracts in scope were read line by line in this version.')
    expect(text).toContain('Compared with `v|1`, kept 1970-01-01. 2 functions and declarations are the same. These are not:')
    expect(text).toContain('| `A.f()` | `src/A.sol` | Changed | F-01 |')
    expect(text).toContain('- `A`: `n` is gone from slot 0. **After an upgrade, a proxy would read its old storage wrongly.**')
    expect(text).toContain('- `A`: gone `function f()`')
    expect(text).toContain('| F-01 | Flaw reproduced (1970-01-01) | No longer reproduced (1970-01-02) |')
    expect(markdown({ ...a, issues: [] }, { sources: {}, tools: [], now: 0 })).not.toContain('## What has changed')
    const remark: Remark = { id: 'N-1', kind: 'question', text: 'q', file: 'src/A.sol', line: 3 }
    const left = gaps({ ...a, issues: [], remarks: [remark, { ...remark, id: 'N-2', answer: 'yes' }] }, { texts, since: built, places: { 'N-2': { same: false } } })
    expect(left).toEqual(expect.arrayContaining([
      '1 question has no answer. Under Reading, write it down.', '1 note or question is about code that has changed since. Under Reading, look whether it still holds.',
      '1 of 3 functions and declarations in scope have changed since you read them.', '1 of 3 functions and declarations in scope are not marked as read.',
      '1 function or declaration is new or changed since v|1, and no finding is about it. Changes lists it.',
    ]))
    expect(gaps(a, { texts, since: built }).join()).not.toContain('no finding is about')
  })
  it('names the versions and settings', () => {
    expect(versions({ forge: '1.0.0', settings: { solc: ['0.8.30'], optimizer: true, optimizerRuns: 200, viaIr: false, evmVersion: 'cancun' }, others: [{ name: 'slither', version: '0.11.0' }] }))
      .toEqual(['forge 1.0.0', 'Solidity compiler 0.8.30, optimizer on (200 runs), via_ir off, EVM version cancun', 'Slither 0.11.0'])
    const settings = { solc: ['0.8.30'], optimizer: false, optimizerRuns: null, viaIr: false, evmVersion: 'osaka', hardfork: 'Amsterdam' }
    expect(versions({ forge: '1.0.0', settings, others: [] })[1]).toContain('EVM version osaka, run under the rules of Amsterdam')
    expect(versions({ forge: null, settings: null, others: [] })).toEqual(['forge of unknown version', 'The compiler settings could not be read.'])
  })
})
