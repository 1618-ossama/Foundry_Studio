// Pure parts of fuzz and invariant campaigns: what forge reports while one runs, the entries of its
// corpus, and the Solidity that runs one of them again.
import type { Hex } from 'viem'
import type { Contract } from '../types'
import { escapeRegex, regressionTest, type Call, type Test } from './tests-model'

export type CampaignKind = 'fuzz' | 'invariant'
/** One fuzz test, or the invariants of one contract, which forge checks in a single campaign. */
export interface Target { id: string; kind: CampaignKind; contract: string; path: string; /** For invariants, the first: forge's records name one. */ fn: string; signature: string; invariants?: string[] }

export const REPLAY_CONTRACT = 'StudioReplay'

/** What the built project has to run a campaign on. */
export function targets(contracts: Contract[]): Target[] {
  return contracts
    .filter((c) => c.test && c.bytecode?.length > 2 && c.name !== REPLAY_CONTRACT)
    .flatMap((c) => {
      const functions = c.abi.filter((i) => i.type === 'function')
      const sign = (i: (typeof functions)[number]) => `${i.name}(${i.inputs.map((x) => x.type).join(',')})`
      const about = { contract: c.name, path: c.source }
      const invariants = functions.filter((i) => /^(invariant|statefulFuzz)/.test(i.name))
      const fuzz = functions.filter((i) => /^test/.test(i.name) && i.inputs.length)
      return [
        ...(invariants.length ? [{ id: `${c.source}:${c.name}`, kind: 'invariant' as const, ...about, fn: invariants[0].name, signature: sign(invariants[0]), invariants: invariants.map((i) => i.name) }] : []),
        ...fuzz.map((i) => ({ id: `${c.source}:${c.name}.${sign(i)}`, kind: 'fuzz' as const, ...about, fn: i.name, signature: sign(i) })),
      ]
    })
}

export const title = (t: Target) => (!t.invariants ? `${t.contract}.${t.fn} (fuzz)`
  : t.invariants.length === 1 ? `${t.contract}.${t.fn} (invariant)` : `${t.contract}: ${t.invariants.length} invariants`)

export const filters = (t: Target) => ({ matchPath: t.path, matchContract: `^${escapeRegex(t.contract)}$`, matchTest: t.invariants ? '^(invariant|statefulFuzz)' : `^${escapeRegex(t.fn)}\\(` })

/** One report of a running campaign. Forge sends them every five seconds. */
export interface Sample {
  /** Seconds since the campaign was started, compiling included. */
  at: number
  edges: number
  corpus: number
  /** Invariant campaigns only. */
  calls?: number
  broken?: number
  workers?: number
}
export interface Broken { at: number; invariant: string; reason: string }

/** Reads forge's JSON reports out of the lines of its stderr; anything else is passed over. */
export function readProgress(lines: { line: string }[], startedSeconds: number): { samples: Sample[]; failures: Broken[] } {
  const samples: Sample[] = [], failures: Broken[] = []
  for (const { line } of lines) {
    if (!line.startsWith('{"timestamp"')) continue
    let v: any
    try {
      v = JSON.parse(line)
    } catch {
      continue
    }
    const at = Math.max(0, Math.round(v.timestamp - startedSeconds)), m = v.metrics
    if (v.event === 'failure') failures.push({ at, invariant: String(v.invariant), reason: String(v.reason) })
    else if (m && typeof m.cumulative_edges_seen === 'number') {
      samples.push({
        at, edges: m.cumulative_edges_seen, corpus: m.corpus_count,
        calls: v.total_txs, broken: m.broken_invariants === undefined ? undefined : m.broken_invariants + (m.broken_assertions ?? 0), workers: v.worker?.count,
      })
    }
  }
  return { samples, failures }
}

/** A call of a corpus entry, as `forge fuzz show` prints it. */
export interface EntryCall { sender: Hex; target: Hex; calldata: Hex; value?: string | null; warp?: string | number | null; roll?: string | number | null; decoded?: { contract?: string; signature?: string; args?: unknown[]; call?: string } | null }
export interface Entry { path: string; sequence: EntryCall[] }

const text = (v: unknown): string => (Array.isArray(v) ? `[${v.map(text).join(', ')}]` : typeof v === 'object' && v ? JSON.stringify(v) : String(v))

/** The same shape forge gives counterexamples, so that both are shown and replayed alike. */
export const entryCalls = (e: Entry): Call[] =>
  e.sequence.map((c) => ({
    sender: c.sender, addr: c.target, calldata: c.calldata, value: c.value, warp: c.warp, roll: c.roll,
    contract_name: c.decoded?.contract, func_name: c.decoded?.signature?.split('(')[0], signature: c.decoded?.signature,
    args: c.decoded?.args?.map(text).join(', '),
  }))

/** A test that sends the entry's calls again, and for an invariant contract checks each invariant afterwards. */
export function entryTest(t: Target, e: Entry): string {
  const fn = t.invariants ? 'invariants' : t.fn
  const test: Test = {
    id: t.id, suite: `${t.path}:${t.contract}`, path: t.path, contract: t.contract, name: t.signature, fn, entry: t.signature,
    kind: t.kind, status: 'Success', ms: 0, logs: [], counterexample: { sequence: t.kind === 'invariant', calls: entryCalls(e) },
  }
  return regressionTest(test)
    .replace(/^\/\/\/ Regression for .*$/m, `/// Runs a corpus entry of ${t.contract} again. Paste into ${t.contract} (${t.path}).`)
    .replace('    invariants();', (t.invariants ?? []).map((name) => `    ${name}();`).join('\n'))
}

/** A file for the debugger: a contract that inherits the test and adds the entry as a unit test. */
export function replayFile(t: Target, e: Entry) {
  const slash = t.path.lastIndexOf('/')
  const path = `${t.path.slice(0, slash + 1)}${REPLAY_CONTRACT}.t.sol`
  const code = [
    'pragma solidity >=0.8.0;',
    '',
    `import {${t.contract}} from "./${t.path.slice(slash + 1)}";`,
    '',
    `contract ${REPLAY_CONTRACT} is ${t.contract} {`,
    ...entryTest(t, e).split('\n').map((l) => `    ${l}`),
    '}',
    '',
  ].join('\n')
  return { path, code, test: `test_regression_${t.invariants ? 'invariants' : t.fn}` }
}
