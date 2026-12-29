import { describe, expect, it } from 'vitest'
import { closed, codeBlock, gaps, markdown, versions } from './audit-report'
import type { Severity as Reported } from './sec-merge'
import { bases, bySeverity, CHECKLIST, create, evidence, mismatch, nextId, open, parse, print, rating, recorded, regressionProof, severity, template, undecided, verdict, type Entry, type Issue, type Surface } from './audit-model'

const issue = (o: Partial<Issue> = {}): Issue => ({ id: 'F-01', title: 'Bank can be drained', impact: 'high', likelihood: 'high', status: 'open', file: 'src/A.sol', line: 3, description: 'd', recommendation: 'r', ...o })
const entry = (o: Partial<Entry> = {}): Entry => ({ signature: 'f()', kind: 'function', mutability: 'nonpayable', file: 'src/A.sol', line: 1, declaredIn: 'A', modifiers: [], guards: [], writes: [], lateWrites: [], calls: [], flags: [], ...o })

describe('audit file', () => {
  it('survives writing and reading', () => {
    const a = { ...create('Bank', 5), scope: ['src/A.sol:A'], checklist: { access: { answer: 'ok' as const, note: 'n' } }, issues: [issue({ proof: { path: 'test/audit/F01.t.sol', contract: 'F01Proof', test: 'test_F01', shows: 'passes', last: { reproduced: true, at: 9, sources: { 'src/A.sol': 'ab' } } } })] }
    expect(parse(print(a))).toEqual(a)
  })
  it('refuses what is not one, and says where', () => {
    const base = JSON.parse(print({ ...create('x', 1), issues: [issue()] }))
    const but = (f: (d: any) => void) => { const d = structuredClone(base); f(d); return () => parse(JSON.stringify(d)) }
    expect(() => parse('{')).toThrow('not valid JSON')
    expect(but((d) => (d.version = 2))).toThrow('version 2')
    expect(but((d) => (d.issues[0].status = 'gone'))).toThrow('issues[0].status is "gone"')
    expect(but((d) => d.issues.push(d.issues[0]))).toThrow('used twice')
    for (const file of ['/etc/passwd', '../x.sol', 'src/../../x', 'a\nb']) expect(but((d) => (d.issues[0].file = file)), file).toThrow('not a path inside')
    expect(but((d) => (d.issues[0].proof = { path: 'a', contract: 'A|B', test: 't', shows: 'passes' }))).toThrow('not a name')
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
    expect([verdict('passes', 'Success'), verdict('passes', 'Failure'), verdict('fails', 'Failure'), verdict('fails', 'Success'), verdict('passes', 'Skipped'), verdict('passes', undefined)]).toEqual([true, false, true, false, null, null])
  })
  it('does not take a status on trust', () => {
    const proof = (reproduced: boolean | null) => ({ path: 'p', contract: 'C', test: 't', shows: 'passes' as const, last: { reproduced, at: 1, sources: { a: '1' } } })
    expect(mismatch(issue({ status: 'fixed' }))).toMatch(/no test/)
    expect(mismatch(issue({ status: 'fixed', proof: proof(true) }))).toMatch(/still shows/)
    expect(mismatch(issue({ status: 'fixed', proof: proof(null) }))).toMatch(/not been run/)
    expect(mismatch(issue({ status: 'fixed', proof: proof(false) }), { a: '2' })).toMatch(/changed since/)
    expect(mismatch(issue({ status: 'fixed', proof: proof(false) }), { a: '1', other: '9' })).toBeUndefined()
    expect(mismatch(issue({ status: 'fixed', proof: proof(false) }), { other: '9' })).toMatch(/changed since/)
    expect(mismatch(issue({ proof: proof(false) }), { a: '1' })).toMatch(/no longer/)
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

  it('finds a report again in the audit, by either tool and any of its lines', () => {
    const of = (o: Partial<Issue>) => recorded(both, [issue({ file: 'src/A.sol', ...o })], [both, lint])?.id
    expect(of({ origin: 'forge lint: reentrancy-eth', line: 19 })).toBe('F-01')
    expect(of({ origin: 'slither: reentrancy-eth', line: 21 })).toBe('F-01')
    expect(of({ origin: 'forge lint: tx-origin', line: 19 })).toBeUndefined()
    expect(of({ origin: 'forge lint: reentrancy-eth', line: 19, file: 'src/B.sol' })).toBeUndefined()
    expect(of({ line: 19 })).toBeUndefined()
  })

  it('follows one that has moved, unless there are two of its kind', () => {
    const moved = [issue({ file: 'src/A.sol', origin: 'forge lint: tx-origin', line: 90 })]
    expect(recorded(lint, moved, [both, lint])?.id).toBe('F-01')
    const twin = one(report('tx-origin', 40, 'medium'))
    expect(recorded(lint, moved, [lint, twin])).toBeUndefined()
    expect(recorded(lint, [...moved, issue({ id: 'F-02', file: 'src/A.sol', origin: 'forge lint: tx-origin', line: 91 })], [lint])).toBeUndefined()
  })

  it('lists risks in scope that nobody has decided on, worst first', () => {
    const all = [lint, both, one(report('custom-errors', 3, 'gas')), one(report('weak-prng', 5, 'high', 'src/B.sol'))]
    const of = (o: object) => undecided({ ...create('x', 1), ...o }, all).map((f) => f.id)
    expect(of({})).toEqual(['reentrancy-eth', 'weak-prng', 'tx-origin'])
    expect(of({ scope: ['src/A.sol:A'] })).toEqual(['reentrancy-eth', 'tx-origin'])
    expect(of({ scope: ['src/A.sol:A'], issues: [issue({ file: 'src/A.sol', line: 19, origin: 'slither: reentrancy-eth', status: 'rejected' })] })).toEqual(['tx-origin'])
    expect(undecided(create('x', 1), undefined)).toEqual([])
    expect(gaps(create('x', 1), {}, 2).join()).toMatch(/2 things that scanners report are not decided/)
    expect(gaps(create('x', 1), {}).join()).not.toMatch(/scanners/)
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
  it('names the versions and settings', () => {
    expect(versions({ forge: '1.0.0', settings: { solc: ['0.8.30'], optimizer: true, optimizerRuns: 200, viaIr: false, evmVersion: 'cancun' }, others: [{ name: 'slither', version: '0.11.0' }] }))
      .toEqual(['forge 1.0.0', 'Solidity compiler 0.8.30, optimizer on (200 runs), via_ir off, EVM version cancun', 'Slither 0.11.0'])
    expect(versions({ forge: null, settings: null, others: [] })).toEqual(['forge of unknown version', 'The compiler settings could not be read.'])
  })
})
