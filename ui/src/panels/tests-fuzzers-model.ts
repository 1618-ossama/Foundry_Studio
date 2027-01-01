// Pure parts of Medusa and Echidna: which contracts they can take, the words for their results, and the
// Forge test that repeats a sequence they found.
import { concatHex, encodeAbiParameters, formatEther, getAddress, padHex, toFunctionSelector, toFunctionSignature, toHex, type AbiFunction, type AbiParameter, type Hex } from 'viem'
import type { Contract } from '../types'
import type { Tone } from '../components/ui'
import { mustReach, outline, type Block } from '../lib/solidity'
import type { FuzzEnded, FuzzRun, FuzzStep, FuzzTest, FuzzTool, Fuzzed } from './fuzz-types'
import { proofPlace } from './audit-model'
import { REPLAY_CONTRACT } from './tests-campaigns-model'
import { listed, untestedText } from './tests-model'

export const TOOL: Record<FuzzTool, string> = { medusa: 'Medusa', echidna: 'Echidna' }

const functions = (c: Contract) => c.abi.filter((i): i is AbiFunction => i.type === 'function')
export const properties = (c: Contract) =>
  functions(c).filter((f) => /^(property_|echidna_)/.test(f.name) && !f.inputs.length && f.outputs.length === 1 && f.outputs[0].type === 'bool').map((f) => `${f.name}()`)

export const targetId = (c: Contract) => `${c.source}:${c.name}`

/** What can be handed to a fuzzer: it deploys one contract, and has no arguments to give it. */
export function targets(contracts: Contract[], mode: FuzzRun['mode']): Contract[] {
  const deployable = contracts.filter((c) =>
    c.bytecode?.length > 2 && c.kind !== 'library' && c.name !== REPLAY_CONTRACT && !c.source.endsWith('.s.sol') &&
    !c.abi.some((i) => i.type === 'constructor' && i.inputs.length))
  const fits = deployable.filter((c) => (mode === 'property'
    ? properties(c).length > 0
    // A Forge test is no target: nothing would call its setUp.
    : functions(c).length > properties(c).length && !functions(c).some((f) => f.name === 'setUp' || f.name === 'IS_TEST')))
  const rank = (c: Contract) => (mode === 'property' ? 0 : properties(c).length ? 0 : c.test ? 2 : 1)
  return fits.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name) || a.source.localeCompare(b.source))
}

export interface Untried {
  /** Of no function that can change something. */
  nothing: boolean
  /** Counted by the tool, and not only read from the lines that ran. */
  sure: boolean
  calls: number
  never: (Pick<FuzzEnded, 'name'> & Partial<FuzzEnded>)[]
}
/** The functions of which no call succeeded. `ends` are those that no call got to the end of, for a tool that does not say how calls ended. */
export function untried(c: Contract, { functions: ended, calls }: Pick<Fuzzed, 'functions' | 'calls'>, ends: string[] = []): Untried | undefined {
  if (!ended) {
    const judges = properties(c), changing = functions(c).filter((f) => !/view|pure/.test(f.stateMutability)).map((f) => toFunctionSignature(f)).filter((f) => !judges.includes(f))
    // Money that is sent changes something, too.
    const nothing = changing.every((f) => ends.includes(f)) && !c.abi.some((i) => i.type === 'receive' || i.type === 'fallback')
    return ends.length ? { nothing, sure: false, calls, never: ends.map((name) => ({ name })) } : undefined
  }
  const called = ended.filter((f) => f.calls), never = called.filter((f) => f.reverts >= f.calls)
  return never.length ? { nothing: never.length === called.length, sure: true, calls: called.reduce((n, f) => n + f.calls, 0), never } : undefined
}
export function untriedText(u: Untried, mode: FuzzRun['mode'], tool: FuzzTool): string {
  const names = u.never.map((f) => f.name), one = names.length === 1, what = one ? 'it does' : 'they do'
  // An assert can come before what reverts, so some may have been checked.
  const so = mode === 'assertion' ? `asserts after the point where ${one ? 'it reverts' : 'they revert'} were ${u.sure ? '' : 'probably '}never reached` : `what ${what} was ${u.sure ? '' : 'probably '}not tested`
  if (!u.sure) return `By ${TOOL[tool]}’s coverage, no call got to the last statement of ${listed(names)}, so ${so}.`
  return mode === 'assertion' ? `No call of ${listed(names)} succeeded, so ${so}.` : untestedText({ ...u, never: names })
}

/** From the most telling to the least. */
export const TONES: Tone[] = ['critical', 'serious', 'warning', 'good']
export function verdict(t: FuzzTest, calls: number, mode: FuzzRun['mode'], u?: Untried): { word: string; tone: Tone } {
  if (t.status === 'failed') return { word: 'Broken', tone: 'critical' }
  // Holding after nothing was tried says nothing.
  if (t.status === 'error' || !calls) return { word: 'Not judged', tone: 'warning' }
  // A property is about all calls, an assert about those of its function.
  const empty = mode === 'property' ? u?.nothing : u?.never.some((f) => f.name === t.name)
  const words = mode === 'property' ? ['Tested nothing', 'Probably tested nothing'] : ['No call succeeded', 'Probably no call succeeded']
  if (empty) return { word: words[u!.sure ? 0 : 1], tone: 'serious' }
  return { word: `Not broken in ${calls.toLocaleString('en-US')} call${calls === 1 ? '' : 's'}`, tone: 'good' }
}

/**
 * The functions whose last statement no call got to, by the lines that ran: Echidna does not say how calls ended.
 * Only those in the contract's own file, and that cannot end well elsewhere.
 */
export function unfinished(c: Contract, mode: FuzzRun['mode'], text: string, lcov: string | null): string[] {
  const record = lcov?.split('end_of_record').find((r) => r.includes(`SF:${c.source}\n`)) ?? ''
  const ran = new Map([...record.matchAll(/^DA:(\d+),(\d+)/gm)].map((m) => [Number(m[1]), Number(m[2])]))
  const all = outline(text).filter((b) => b.kind === 'contract'), found: Block[] = []
  /** The contract and what it inherits from, about in the order in which Solidity looks for a function. */
  const add = (name: string) => {
    const b = all.find((x) => x.name === name)
    if (!b || found.includes(b)) return
    found.push(b)
    const parents = /\bis\b([^]*)/.exec(b.head)?.[1].replace(/\([^]*?\)/g, '').split(',') ?? []
    for (const p of parents.reverse()) add(p.trim().split('.').pop()!)
  }
  add(c.name)
  const judges = new Set(properties(c))
  return functions(c).filter((f) => {
    if (judges.has(toFunctionSignature(f)) || (mode === 'property' && /view|pure/.test(f.stateMutability))) return false
    const named = found.map((b) => b.blocks.filter((x) => x.name.startsWith(`${f.name}(`))).find((l) => l.length)
    // Which of several with one name is meant cannot be told from here.
    const line = named?.length === 1 ? mustReach(text, named[0]) : undefined
    return line !== undefined && ran.get(line) === 0
  }).map((f) => toFunctionSignature(f))
}

// Both tools' own defaults, seen with Medusa 1.5.1 and Echidna 2.4.0.
const DEPLOYER = '0x0000000000000000000000000000000000030000'
const CHECKER = '0x0000000000000000000000000000000000010000'
const SETTING = {
  medusa: { block: 1, time: 1, balance: 'type(uint128).max', says: 'block 1 at time 1, balances of 2^128 - 1 wei' },
  echidna: { block: 4_370_000, time: 1_524_785_992, balance: '0xffffffff', says: 'block 4370000 at time 1524785992, balances of 4294967295 wei' },
}
/** Echidna does not deploy from the deployer's nonce, so the address is put there. */
const ECHIDNA_TARGET = '0x00a329c0648769A73afAc7F9381E08FB43dBEA72'
export const SENDERS: Record<string, string> = { [CHECKER]: 'Sender 1', '0x0000000000000000000000000000000000020000': 'Sender 2', [DEPLOYER]: 'Deployer' }
export const settingText = (tool: FuzzTool) => `${TOOL[tool]}’s own defaults: deployer 0x30000, ${SETTING[tool].says}, chain id 1`

export const valueText = (wei: string) => (BigInt(wei) >= 10n ** 15n ? `${formatEther(BigInt(wei))} ETH` : `${wei} wei`)
export const callText = (s: FuzzStep) => (s.function ? `${s.function.split('(')[0]}(${s.args.join(', ')})` : 'No call, time passes')
export const passed = (s: FuzzStep) => [s.time && `${s.time} s`, s.blocks && `${s.blocks} block${s.blocks === 1 ? '' : 's'}`].filter(Boolean).join(' and ')

/** A literal as read, before its type gives it a meaning. */
type Node = { list: Node[] } | { bytes: number[] } | { word: string }

function parse(text: string): Node {
  let at = 0
  const fail = () => { throw new Error(`cannot read ${text}`) }
  const space = () => { while (/\s/.test(text[at] ?? '')) at++ }
  const eat = (c: string) => { space(); return text[at] === c && !!++at }
  const string = (): number[] => {
    const quote = text[at++], out: number[] = []
    const push = (s: string) => out.push(...new TextEncoder().encode(s))
    while (at < text.length && text[at] !== quote) {
      if (text[at] !== '\\') { const c = String.fromCodePoint(text.codePointAt(at)!); push(c); at += c.length; continue }
      const e = text[at + 1]
      at += 2
      if (e === 'x') { out.push(Number.parseInt(text.slice(at, at + 2), 16)); at += 2 }
      else if (e === 'u') { push(String.fromCharCode(Number.parseInt(text.slice(at, at + 4), 16))); at += 4 }
      else push(({ n: '\n', r: '\r', t: '\t' } as Record<string, string>)[e] ?? e)
    }
    if (text[at++] !== quote) fail()
    return out
  }
  const value = (): Node => {
    space()
    const open = text[at]
    if (open === '[' || open === '(') {
      at++
      const close = open === '[' ? ']' : ')', list: Node[] = []
      while (!eat(close)) {
        list.push(value())
        if (!eat(',')) { if (!eat(close)) fail(); break }
      }
      return { list }
    }
    if (open === '"' || open === "'") return { bytes: string() }
    const word = /^[^,()[\]"'\s]*/.exec(text.slice(at))![0]
    at += word.length
    if (word === 'hex') {
      const digits = String.fromCharCode(...string())
      return { bytes: digits.match(/../g)?.map((b) => Number.parseInt(b, 16)) ?? [] }
    }
    if (word === 'unicode') return { bytes: string() }
    // A cast such as int8(-1) says nothing that the parameter's type does not.
    if (text[at] === '(') { at++; const inner = value(); if (!eat(')')) fail(); return inner }
    if (!word) fail()
    return { word }
  }
  const node = value()
  space()
  if (at !== text.length) fail()
  return node
}

function typed(node: Node, p: AbiParameter): unknown {
  const array = /^(.*)\[\d*\]$/.exec(p.type)
  const components = 'components' in p ? p.components : undefined
  const bad = () => { throw new Error(`not a ${p.type}`) }
  if (array) return 'list' in node ? node.list.map((n) => typed(n, { ...p, type: array[1] })) : bad()
  if (p.type === 'tuple') return 'list' in node && node.list.length === components!.length ? node.list.map((n, i) => typed(n, components![i])) : bad()
  if ('list' in node) return bad()
  const word = 'word' in node ? node.word.replace(/_/g, '') : undefined
  if (p.type === 'string' || p.type.startsWith('bytes')) {
    const hex: Hex = 'bytes' in node ? toHex(Uint8Array.from(node.bytes)) : /^0x([0-9a-fA-F]{2})*$/.test(word!) ? (word as Hex) : bad()
    const size = Number(p.type.slice(5))
    return p.type.startsWith('bytes') && size ? padHex(hex, { dir: 'right', size }) : hex
  }
  if (word === undefined) return bad()
  if (p.type === 'bool') return word === 'true' || (word === 'false' ? false : bad())
  if (p.type === 'address') return getAddress(word.toLowerCase())
  return /^u?int/.test(p.type) ? BigInt(word) : bad()
}

/** A string is encoded like bytes, and need not be text. */
const raw = (p: AbiParameter): AbiParameter =>
  ({ ...p, type: p.type.replace(/^string/, 'bytes'), ...('components' in p && { components: p.components.map(raw) }) })

/** What the call sends. Throws if the contract has no such function, or an argument cannot be read. */
export function calldata(c: Contract, s: FuzzStep): Hex {
  const f = functions(c).find((x) => toFunctionSignature(x) === s.function)
  if (!f) throw new Error(`${c.name} has no function ${s.function}`)
  if (f.inputs.length !== s.args.length) throw new Error(`${s.function} has ${f.inputs.length} parameters, not ${s.args.length}`)
  const values = f.inputs.map((p, i) => typed(parse(s.args[i]), p))
  return concatHex([toFunctionSelector(f), encodeAbiParameters(f.inputs.map(raw), values)])
}

const address = (a: string) => (BigInt(a) < 1n << 32n ? `address(0x${BigInt(a).toString(16)})` : getAddress(a))

/** From the folder `dir` to the file `path`, both from the project's root. */
export function relative(dir: string, path: string) {
  const from = dir.split('/').filter(Boolean), to = path.split('/')
  while (from.length && to.length > 1 && from[0] === to[0]) { from.shift(); to.shift() }
  return `${from.length ? '../'.repeat(from.length) : './'}${to.join('/')}`
}

export interface Repeat { tool: FuzzTool; mode: FuzzRun['mode']; contract: Contract; testDir: string }

/**
 * A test file, for the test folder, that deploys the contract as the tool does, repeats the sequence and
 * fails where the property is broken. `name` is the test contract's, `test` the function's.
 */
export function sequenceTest(r: Repeat, t: FuzzTest, name = `${r.contract.name}SequenceTest`, test = `test_${r.tool}_${t.name.split('(')[0]}`) {
  const { tool, contract } = r
  const set = SETTING[tool]
  const clash = ['Test', 'Vm', name].includes(contract.name)
  const type = clash ? 'Target' : contract.name
  const as = (who: string) => [`        vm.prank(${address(who)}, ${address(who)});`]
  const body = [
    `        // As in ${settingText(tool).replace('’', "'")}.`,
    '        vm.chainId(1);',
    `        vm.roll(${set.block});`,
    `        vm.warp(${set.time});`,
    `        vm.deal(${address(DEPLOYER)}, ${set.balance});`,
  ]
  if (tool === 'medusa') body.push(...as(DEPLOYER), `        ${type} target = new ${type}();`)
  else {
    body.push(
      ...as(DEPLOYER),
      `        deployCodeTo("${contract.source}:${contract.name}", ${ECHIDNA_TARGET});`,
      `        ${type} target = ${type}(payable(${ECHIDNA_TARGET}));`,
      `        vm.setNonce(address(target), 1);`,
    )
  }
  if (t.sequence.some((s) => s.function)) body.push('        bool ok;')
  let block = set.block, time = set.time
  // In assertion mode the broken function is the last call, and it is that call which fails.
  const last = r.mode === 'assertion' ? t.sequence.findLastIndex((s) => s.function === t.name) : -1
  t.sequence.forEach((s, i) => {
    body.push('', `        // ${i + 1}. ${callText(s).replace(/\s+/g, ' ')}`)
    if (s.blocks) body.push(`        vm.roll(${(block += s.blocks)});`)
    if (s.time) body.push(`        vm.warp(${(time += s.time)});`)
    if (!s.function) return
    const value = BigInt(s.value)
    body.push(`        vm.deal(${address(s.sender)}, uint256(${set.balance})${value ? ` + ${value}` : ''});`, ...as(s.sender))
    const call = `address(target).call${value ? `{value: ${value}}` : ''}(hex"${calldata(contract, s).slice(2)}");`
    if (i !== last) return body.push(`        (ok,) = ${call}`)
    body.push(
      '        bytes memory ret;',
      `        (ok, ret) = ${call}`,
      '        if (!ok) {',
      '            assembly { revert(add(ret, 32), mload(ret)) }',
      '        }',
    )
  })
  if (r.mode === 'property') body.push('', ...as(CHECKER), `        assertTrue(target.${t.name}, "${t.name} is false");`)
  const code = [
    '// SPDX-License-Identifier: MIT',
    'pragma solidity >=0.8.0;',
    '',
    'import {Test} from "forge-std/Test.sol";',
    `import {${contract.name}${clash ? ' as Target' : ''}} from "${relative(r.testDir, contract.source)}";`,
    '',
    `/// ${TOOL[tool]} broke ${contract.name}.${t.name} with these calls.`,
    `contract ${name} is Test {`,
    `    function ${test}() public {`,
    ...body,
    '    }',
    '}',
    '',
  ].join('\n')
  return { code, test }
}

/** The file the debugger runs, which is removed again afterwards. */
export function replayOf(r: Repeat, t: FuzzTest) {
  const path = `${r.testDir.replace(/\/+$/, '')}/${REPLAY_CONTRACT}.t.sol`
  return { path, ...sequenceTest(r, t, REPLAY_CONTRACT) }
}

/** The same test as the proof of the issue `id`, in the audit's folder. */
export function proofOf(r: Repeat, t: FuzzTest, id: string) {
  const { dir, ...place } = proofPlace(id, r.testDir)
  return { ...place, shows: 'fails' as const, code: sequenceTest({ ...r, testDir: dir }, t, place.contract, place.test).code }
}

const stepLine = (s: FuzzStep, i: number) =>
  `${i + 1}. ${callText(s)}${s.function ? ` from ${s.sender}` : ''}${BigInt(s.value) ? ` with ${valueText(s.value)}` : ''}${passed(s) ? `, after ${passed(s)}` : ''}`

/** A finding for the audit: the sequence in words, so that it can be read without the run. */
export function finding(r: Repeat, t: FuzzTest) {
  const steps = t.sequence.length ? `\n\n\`\`\`\n${t.sequence.map(stepLine).join('\n')}\n\`\`\`` : ' It is broken right after deployment.'
  return {
    title: `${r.contract.name}.${t.name} is broken`,
    file: r.contract.source,
    origin: `${r.tool}: ${r.contract.name}.${t.name}`,
    description: `${TOOL[r.tool]} broke ${r.mode === 'property' ? 'the property' : 'an assertion in'} \`${t.name}\`${t.reason ? ` (${t.reason})` : ''}.${steps}`,
  }
}

export const fuzzReport = (request: FuzzRun, version: string | null, at: number, r: Fuzzed, u?: Untried) => ({
  format: 'foundry-studio/fuzzer', version: 1, ran: new Date(at).toISOString(), toolVersion: version, settings: request,
  stopped: r.stopped, calls: r.calls, seconds: r.seconds, coverage: r.coverage, corpus: r.corpus,
  tests: r.tests.map((t) => ({ name: t.name, verdict: verdict(t, r.calls, request.mode, u).word, reason: t.reason, sequence: t.sequence })),
  // Of these no call succeeded: as counted, or as likely as the lines that ran make it.
  functions: r.functions, neverSucceeded: u?.sure ? u.never.map((f) => f.name) : [], probablyNeverSucceeded: u?.sure === false ? u.never.map((f) => f.name) : [],
})

export const EXAMPLE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Tally {
    uint256 public total;

    function add(uint8 amount) public {
        total += amount;
    }

    /// Checked between calls. False means broken.
    function property_total_stays_small() public view returns (bool) {
        return total < 1000;
    }
}
`
