// Reads the results of `forge test --symbolic`.
import type { Contract } from '../types'
import { REPLAY_CONTRACT } from './tests-campaigns-model'
import { escapeRegex, parseResult, type Test } from './tests-model'

export type Outcome = 'broken' | 'undecided' | 'failed' | 'proved'
export interface Property {
  test: Test
  outcome: Outcome
  /** Why there is no answer. */
  reason?: string
  advice?: string
  paths: number
  questions: number
  solverMs: number
  bounds?: { timeout: number; paths: number; depth: number; loop: number | null; length: number; /** Calls per sequence. */ calls?: number }
  assumptions: string[]
  /** Forge ran the counterexample for real and it failed there, too. */
  confirmed: boolean
  /** How a broken invariant was found: forge also fuzzes it, and replays failures it saved. */
  foundBy?: 'solver' | 'fuzzing' | 'saved'
}

function undecided(kind: string, reason: string): string {
  if (kind === 'revert_all') return 'Every path reverted before an assertion was reached, so nothing was checked. Look for what it needs first: a state that setUp does not bring about, or a require that no input fulfils.'
  if (/target senders/i.test(reason)) return 'Name who sends the calls: add targetSender(address(0xB0B)) to setUp.'
  if (/payable/i.test(reason)) return 'Symbolic sequences cannot send value. Keep payable functions out with targetSelector or excludeSelector, or drive them through a handler.'
  if (kind === 'timeout') return 'The solver ran out of time. Allow it more, use smaller integer types, or narrow the inputs with vm.assume. Products and divisions of two unknowns are the hardest.'
  if (/depth|path|loop/i.test(reason)) return 'There are more or longer paths than the limits allow, usually because of a loop. Set how many iterations to follow, or bound the input that controls it with vm.assume.'
  return 'Forge cannot model something this property does. Try a simpler property.'
}

export function readProperties(result: Record<string, any>): Property[] {
  const all = parseResult(result).flatMap((s) => s.tests).map((test): Property => {
    const raw = result[test.suite]?.test_results?.[test.entry], y = raw?.symbolic, n = y?.solver?.stats ?? {}, b = y?.bounds
    // Forge fuzzes an invariant whatever the solver says, so a sequence that breaks it counts however it was found.
    const sequence = test.kind === 'invariant' && test.status === 'Failure' && !!test.counterexample
    const outcome: Outcome = y?.status === 'fail_counterexample' || sequence ? 'broken' : y?.status === 'pass' ? 'proved' : y?.status === 'incomplete' ? 'undecided' : 'failed'
    return {
      test, outcome,
      reason: outcome === 'undecided' ? y.incomplete?.reason ?? test.reason : test.reason,
      advice: outcome === 'undecided' ? undecided(y.incomplete?.kind ?? '', y.incomplete?.reason ?? '') : undefined,
      paths: n.paths ?? 0, questions: n.solver_queries ?? 0, solverMs: n.solver_time_ms ?? 0,
      bounds: b && { timeout: b.timeout_seconds, paths: b.max_paths, depth: b.max_depth, loop: b.loop_bound ?? null, length: b.default_dynamic_length, ...(test.kind === 'invariant' && { calls: b.invariant_depth }) },
      assumptions: (y?.assumptions ?? []).filter((a: any) => a.kind !== 'bounded_exploration').map((a: any) => a.description),
      confirmed: y?.replay?.status === 'confirmed',
      foundBy: outcome !== 'broken' || test.kind !== 'invariant' ? undefined : y?.status === 'fail_counterexample' ? 'solver' : y ? 'fuzzing' : 'saved',
    }
  })
  const order: Outcome[] = ['broken', 'failed', 'undecided', 'proved']
  return all.sort((a, b) => order.indexOf(a.outcome) - order.indexOf(b.outcome))
}

export interface Candidate { id: string; contract: string; path: string; fn: string; invariant?: boolean }
/** The functions forge would test symbolically: properties, then invariants. */
export const candidates = (contracts: Contract[]): Candidate[] =>
  contracts.filter((c) => c.test && c.name !== REPLAY_CONTRACT).flatMap((c) => c.abi.flatMap((i): Candidate[] => {
    if (i.type !== 'function') return []
    const invariant = /^(invariant|statefulFuzz)/.test(i.name)
    if (!invariant && !/^(check|prove)/.test(i.name)) return []
    // An abstract contract has nothing to run.
    if (invariant && c.bytecode === '0x') return []
    return [{ id: `${c.source}:${c.name}.${i.name}(${i.inputs.map((x) => x.type).join(',')})`, contract: c.name, path: c.source, fn: i.name, ...(invariant && { invariant }) }]
  }))

const signature = (c: Candidate) => c.id.slice(c.id.lastIndexOf('.', c.id.indexOf('(')) + 1)
/** Filters for one of them, or for all properties or all invariants. */
export const filterFor = (c?: Candidate, invariants = false) => c
  ? { matchPath: c.path, matchContract: `^${escapeRegex(c.contract)}$`, matchTest: c.id.includes('tuple') ? `^${escapeRegex(c.fn)}\\(` : `^${escapeRegex(signature(c))}$` }
  : { matchPath: undefined, matchContract: undefined, matchTest: invariants ? '^(invariant|statefulFuzz)' : '^(check|prove)' }

/** Length matters only for inputs that have one. */
export const isDynamic = (name: string) => /bytes[,)]|string|\[\]/.test(name)
