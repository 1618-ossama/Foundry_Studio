// Pure parsing of `forge test --json -vvvv` output.
import { VM } from '../lib/evm'
import { getAddress, toFunctionSelector, toHex, type Abi, type Hex } from 'viem'
import { int } from '../lib/format'
import type { CallFrame } from '../types'

export type Status = 'Success' | 'Failure' | 'Skipped'
export type Kind = 'unit' | 'fuzz' | 'invariant' | 'setup'
export interface Call {
  sender: Hex
  addr?: Hex
  calldata: Hex
  contract_name?: string | null
  func_name?: string | null
  signature?: string | null
  args?: string | null
  value?: string | null
  warp?: string | number | null
  roll?: string | number | null
  fuzz_seed?: string
  fuzz_run?: number
}
export interface Counterexample { calls: Call[]; sequence: boolean; original?: number }
export interface Metric { calls: number; reverts: number; discards: number }
export interface Test {
  id: string
  suite: string
  path: string
  contract: string
  /** Signature shown to the user. */
  name: string
  /** Function to match when rerunning or opening. */
  fn: string
  /** Forge's key in `test_results`; several invariants can share one. */
  entry: string
  kind: Kind
  status: Status
  reason?: string
  ms: number
  gas?: number
  runs?: number
  mean?: number
  median?: number
  calls?: number
  reverts?: number
  metrics?: Record<string, Metric>
  predicates?: { name: string; status: Status; reason?: string }[]
  /** A revert or assertion inside a handler, not a broken invariant. */
  handler?: boolean
  counterexample?: Counterexample
  logs: string[]
}
export interface Suite { id: string; path: string; contract: string; ms: number; warnings: string[]; tests: Test[] }

const UNIT_MS: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1, µs: 0.001, us: 0.001, ns: 0.000001 }
/** Parses Rust's humantime form, e.g. "10ms 567µs 97ns". */
export const parseDuration = (s = '') =>
  [...s.matchAll(/(\d+(?:\.\d+)?)\s*(ms|µs|us|ns|h|m|s)/g)].reduce((t, [, n, u]) => t + Number(n) * UNIT_MS[u], 0)

const bare = (s: string) => s.split('(')[0]
const readCounterexample = (c: any): Counterexample | undefined => {
  if (c?.Single) return { sequence: false, calls: [c.Single] }
  if (c?.Sequence) return { sequence: true, original: c.Sequence[0], calls: c.Sequence[1] }
}

function parseEntry(suite: string, path: string, contract: string, entry: string, r: any): Test[] {
  const kindName = Object.keys(r.kind ?? {})[0]
  const k = r.kind?.[kindName] ?? {}
  const kind: Kind = bare(entry) === 'setUp' ? 'setup' : kindName === 'Fuzz' ? 'fuzz' : kindName === 'Invariant' ? 'invariant' : 'unit'
  const base: Test = {
    id: `${suite}::${entry}`,
    suite, path, contract, entry, kind,
    name: entry,
    fn: bare(entry),
    status: r.status,
    reason: r.reason ?? undefined,
    ms: parseDuration(r.duration),
    logs: r.decoded_logs ?? [],
    counterexample: readCounterexample(r.counterexample),
  }
  if (kind === 'unit') return [{ ...base, gas: k.gas }]
  if (kind === 'fuzz') return [{ ...base, runs: k.runs, mean: k.mean_gas, median: k.median_gas }]
  if (kind !== 'invariant') return [base]

  const stats = { ...base, runs: k.runs, calls: k.calls, reverts: k.reverts, metrics: k.metrics }
  const failures: any[] = r.invariant_failures ?? []
  const predicates: any[] | undefined = r.invariant_predicate_results
  const one = (name: string, status: Status, reason: string | undefined): Test => {
    const f = failures.find((x) => x.name === name)
    return {
      ...stats,
      id: `${suite}::${name}()`,
      name: `${name}()`,
      fn: name,
      status,
      reason: reason ?? f?.reason ?? undefined,
      counterexample: readCounterexample(f?.counterexample) ?? (predicates || status === 'Success' ? undefined : base.counterexample),
      predicates: predicates?.map((p) => ({ name: p.name, status: p.status, reason: p.reason ?? undefined })),
    }
  }
  const rows = predicates?.length
    ? predicates.map((p) => one(p.name, p.status, p.reason ?? undefined))
    : // Forge fails the whole entry for a handler assertion even though the invariant itself held.
      [r.invariant_handler_failures?.length && !failures.length ? one(base.fn, 'Success', undefined) : one(base.fn, base.status, base.reason)]
  const handlers: Test[] = (r.invariant_handler_failures ?? []).map((h: any) => {
    const target = String(h.name).split(':').filter(Boolean).pop()
    return {
      ...stats,
      id: `${suite}::handler ${h.name}`,
      name: `assertion in ${String(h.name).split(':').filter(Boolean).slice(-2).join('.')}`,
      fn: base.fn,
      handler: true,
      status: 'Failure',
      reason: h.reason ?? `${target} failed`,
      counterexample: readCounterexample(h.counterexample),
      predicates: undefined,
    }
  })
  return [...rows, ...handlers]
}

export function parseResult(result: Record<string, any>): Suite[] {
  return Object.entries(result ?? {}).map(([id, s]) => {
    const cut = id.lastIndexOf(':')
    const path = id.slice(0, cut), contract = id.slice(cut + 1)
    return {
      id, path, contract,
      ms: parseDuration(s.duration),
      warnings: s.warnings ?? [],
      tests: Object.entries(s.test_results ?? {}).flatMap(([entry, r]) => parseEntry(id, path, contract, entry, r)),
    }
  })
}

export const allTests = (suites: Suite[]) => suites.flatMap((s) => s.tests)
/** What a campaign that passed has not tested. Forge counts a call that reverts like any other, and calls that a pass. */
export interface Untested {
  /** No call succeeded, so the pass says nothing. */
  nothing: boolean
  calls: number
  /** Functions of which no call succeeded, as `Contract.function`. */
  never: string[]
}
export function untested(t: Pick<Test, 'kind' | 'status' | 'calls' | 'reverts' | 'metrics'>): Untested | undefined {
  if (t.status !== 'Success' || t.kind !== 'invariant') return
  const calls = t.calls ?? 0, each = Object.entries(t.metrics ?? {})
  // What `vm.assume` turned away is among the calls of a function, but not among those of the campaign.
  const never = each.filter(([, m]) => m.calls <= m.reverts + m.discards).map(([name]) => name.split(':').pop()!).sort()
  const nothing = each.length ? never.length === each.length : calls <= (t.reverts ?? 0)
  return nothing || never.length ? { nothing, calls, never } : undefined
}
export const testedNothing = (t: Parameters<typeof untested>[0]) => !!untested(t)?.nothing
/** `a`, `a and b`, `a, b and c`. */
export const listed = (names: string[]) => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
export function untestedText({ nothing, calls, never }: Untested): string {
  if (!nothing) return `No call of ${listed(never)} succeeded, so what ${never.length === 1 ? 'it does' : 'they do'} was not tested.`
  return calls ? `${calls === 1 ? 'The only call' : `Each of the ${int(calls)} calls`} reverted, so nothing was tested.` : 'No call was made, so nothing was tested.'
}

/** Which test to show after a run: the one on screen, unless that is fine and another has begun to fail. */
export function toShow(tests: Test[], shown: string | null, before: Test[] = []) {
  const failures = tests.filter((t) => t.status === 'Failure')
  const known = new Set(before.filter((t) => t.status === 'Failure').map((t) => t.id))
  const kept = tests.find((t) => t.id === shown), broken = failures.find((t) => !known.has(t.id))
  return kept && (kept.status === 'Failure' || !broken) ? kept : broken ?? failures[0] ?? tests.find(testedNothing) ?? tests[0]
}
export function counts(tests: Test[]) {
  const n = { Success: 0, Failure: 0, Skipped: 0 }
  for (const t of tests) n[t.status]++
  return n
}
/** The one gas figure comparable across runs. */
export const gasOf = (t: Test) => (t.kind === 'unit' ? t.gas : t.kind === 'fuzz' && t.runs ? t.mean : undefined)

/** Removes the bulky parts (traces, raw logs) from a stored result. */
export function slim(result: Record<string, any>): Record<string, any> {
  return Object.fromEntries(
    Object.entries(result).map(([id, s]) => [
      id,
      { ...s, test_results: Object.fromEntries(Object.entries<any>(s.test_results ?? {}).map(([n, { traces: _t, logs: _l, ...r }]) => [n, r])) },
    ]),
  )
}

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** A path as a glob that matches only that path. */
export const escapeGlob = (path: string) => path.replace(/[*?{}[\]\\]/g, '\\$&')

/** Filters selecting exactly these tests (forge matches the test filter against the signature). */
export function matchFor(tests: Test[]): { matchTest?: string; matchContract: string } {
  const alt = (xs: string[]) => [...new Set(xs)].map(escapeRegex).join('|')
  return {
    matchContract: `^(${alt(tests.map((t) => t.contract))})$`,
    // A failed setUp has no test to name: rerun its whole contract.
    matchTest: tests.some((t) => t.kind === 'setup') ? undefined : `^(${alt(tests.map((t) => t.fn))})\\(`,
  }
}

/** Filters selecting this one test, even among overloads. */
export const exactly = (t: Test) => ({
  matchPath: t.path,
  matchContract: `^${escapeRegex(t.contract)}$`,
  matchTest: t.kind === 'setup' ? undefined : t.kind === 'invariant' ? `^${escapeRegex(t.fn)}\\(` : `^${escapeRegex(t.name)}$`,
})

/** The options that run this test again as it was run with `opts`, with the inputs it failed on. */
export const again = (t: Test, opts: Record<string, unknown>): Record<string, unknown> => ({ ...opts, fuzzSeed: t.counterexample?.calls[0]?.fuzz_seed ?? opts.fuzzSeed, ...exactly(t) })

/** A Solidity test that replays the counterexample; paste it into the same test contract. */
export function regressionTest(t: Test, seed?: string): string {
  const c = t.counterexample!
  const oneLine = (s: string) => s.replace(/\s+/g, ' ')
  const out = [`/// Regression for ${t.contract}.${t.name}. Paste into ${t.contract} (${t.path}).`]
  if (t.reason) out.push(`/// Failure: ${oneLine(t.reason)}`)
  if (seed) out.push(`/// Fuzz seed: ${seed}`)
  out.push(`function test_regression_${t.handler ? `${c.calls.at(-1)?.func_name ?? t.fn}_handler` : t.fn}() public {`)
  if (!c.sequence) {
    const [x] = c.calls
    if (x.args) out.push(`    // ${t.fn}(${oneLine(x.args)})`)
    out.push(
      `    (bool ok, bytes memory ret) = address(this).call(hex"${x.calldata.slice(2)}");`,
      '    if (!ok) {',
      '        assembly { revert(add(ret, 32), mload(ret)) }',
      '    }',
    )
  } else {
    if (c.calls.length) out.push('    bool ok;')
    c.calls.forEach((x, i) => {
      const target = x.contract_name?.split(':').pop() ?? 'target'
      out.push(`    // ${i + 1}. ${target}.${x.func_name ?? x.calldata.slice(0, 10)}(${oneLine(x.args ?? '')})`)
      if (Number(x.warp)) out.push(`    vm.warp(block.timestamp + ${BigInt(x.warp!)});`)
      if (Number(x.roll)) out.push(`    vm.roll(block.number + ${BigInt(x.roll!)});`)
      const value = x.value && BigInt(x.value) > 0n ? BigInt(x.value) : 0n
      if (value) out.push(`    vm.deal(${getAddress(x.sender)}, ${value});`)
      out.push(`    vm.prank(${getAddress(x.sender)});`)
      out.push(`    (ok,) = ${x.addr ? getAddress(x.addr) : 'address(this)'}.call${value ? `{value: ${value}}` : ''}(hex"${x.calldata.slice(2)}");`)
    })
    // A handler failure is the last call itself failing; a broken invariant is checked afterwards.
    out.push(t.handler ? '    assertTrue(ok, "handler call failed");' : `    ${t.fn}();`)
  }
  out.push('}')
  return out.join('\n')
}

export { VM }
export const CONSOLE = '0x000000000000000000636f6e736f6c652e6c6f67'

interface ArenaNode {
  children: number[]
  trace: { kind: string; caller: Hex; address: Hex; value?: Hex; data: Hex; output?: Hex; gas_used: number; gas_limit?: number; success: boolean; status?: string | null }
  logs: { address?: Hex; raw_log?: { topics: Hex[]; data: Hex }; topics?: Hex[]; data?: Hex }[]
  ordering?: ({ Call: number } | { Log: number })[]
}
export interface Arena { arena: ArenaNode[] }
export type Phase = 'Deployment' | 'Setup' | 'Execution'
export type Traces = [Phase, Arena][]

/** Forge's flat call arena as nested frames; `position` keeps each log's place among the calls. */
export function toFrame({ arena }: Arena, idx = 0): CallFrame {
  const n = arena[idx], t = n.trace
  const logs: NonNullable<CallFrame['logs']> = []
  let before = 0
  for (const o of n.ordering ?? []) {
    if ('Call' in o) before++
    else if ('Log' in o) {
      const l = n.logs[o.Log]
      const raw = l?.raw_log ?? l
      if (raw?.topics) logs.push({ address: l.address ?? t.address, topics: raw.topics, data: raw.data ?? '0x', position: toHex(before) })
    }
  }
  return {
    type: t.kind,
    from: t.caller,
    to: t.address,
    value: t.value,
    gas: toHex(t.gas_limit ?? 0),
    gasUsed: toHex(t.gas_used),
    input: t.data,
    output: t.output,
    error: t.success ? undefined : (t.status ?? 'Revert'),
    calls: n.children.map((c) => toFrame({ arena }, c)),
    logs,
  }
}

export function findTraces(result: Record<string, any>, t: Test): Traces {
  return result[t.suite]?.test_results?.[t.entry]?.traces ?? []
}
/** Cheatcodes that leave something behind, or depend on more than the sources: programs, files, the environment, other nodes, the clock. */
const OUTSIDE = /^(ffi|tryFfi|prompt|sleep|unixTime|write|remove|copyFile|createDir|closeFile|read|exists|isFile|isDir|env|setEnv|create(Select)?Fork|rollFork|selectFork|rpc|eth_getLogs|transact)/
/** Whether the test reached outside of itself. `cheatcodes` are those it can know; without them, nobody can say. */
export function reachesOutside(traces: Traces, cheatcodes: Abi | undefined): boolean {
  if (!cheatcodes) return true
  const selectors = new Set<string>(cheatcodes.flatMap((f) => (f.type === 'function' && OUTSIDE.test(f.name) ? [toFunctionSelector(f)] : [])))
  return traces.some(([, { arena }]) => arena.some(({ trace }) => trace.address.toLowerCase() === VM && selectors.has(trace.data.slice(0, 10))))
}
export const labeledAddresses = (result: Record<string, any>, t: Test): Record<string, string> =>
  result[t.suite]?.test_results?.[t.entry]?.labeled_addresses ?? {}
