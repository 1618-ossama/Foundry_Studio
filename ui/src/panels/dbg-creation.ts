// Which contract a constructor's frame runs, and where each step's code comes from.
import { decodeAbiParameters, decodeFunctionData, parseAbi, toFunctionSelector, type AbiFunction, type AbiParameter, type Hex } from 'viem'
import { formatValue } from '../lib/abi'
import { disassemble, matchCreation, type Step } from '../lib/evm'
import { nameOf } from '../lib/names'
import type { Contract } from '../types'
import { memSlice, sourceStep, top, type Analysis, type Frame } from './dbg-trace'

export interface Creation {
  name?: string
  /** The artifact with its creation code and source map in place of the runtime ones. */
  code?: Contract
  /** The constructor's, decoded; absent where the ABI does not describe them. */
  args?: string[]
  /** Why there is no source, in a sentence. */
  why?: string
}

/** Which of the things that a contract was compiled to has run: the one that has these instructions at these places. */
export function versionThatRan(all: Contract[], steps: Pick<Step, 'pc' | 'op'>[]): Contract | undefined {
  return all.find((c) => {
    const at = new Map(disassemble(c.deployedBytecode).map((i) => [i.pc, i.op]))
    return steps.every((s) => at.get(s.pc) === s.op)
  })
}

const creations = new WeakMap<Contract, Contract>()
/**
 * `c` as it is while its constructor runs: the creation code and its map in place of the runtime ones, so
 * that everything that maps a pc to source works unchanged. Nothing without a creation source map.
 */
export function creationCode(c: Contract): Contract | undefined {
  if (!c.creationSourceMap) return
  if (!creations.has(c)) creations.set(c, { ...c, deployedBytecode: c.bytecode, sourceMap: c.creationSourceMap, immutables: null })
  return creations.get(c)
}

const DEPLOY_CODE = parseAbi([
  'function deployCode(string)', 'function deployCode(string,bytes)', 'function deployCode(string,uint256)', 'function deployCode(string,bytes,uint256)',
  'function deployCode(string,bytes32)', 'function deployCode(string,bytes,bytes32)', 'function deployCode(string,uint256,bytes32)', 'function deployCode(string,bytes,uint256,bytes32)',
])

const NO_MEMORY = 'Memory was not recorded for this trace, so the init code that ran here is not known.'

function decodeArgs(c: Contract, data: string): string[] | undefined {
  const inputs: readonly AbiParameter[] = c.abi.find((i) => i.type === 'constructor')?.inputs ?? []
  try {
    return inputs.length ? decodeAbiParameters(inputs, `0x${data}`).map(formatValue) : []
  } catch {
    return undefined
  }
}

const found = (c: Contract, args: string): Creation => {
  const code = creationCode(c)
  return { name: c.name, code, args: decodeArgs(c, args), why: code ? undefined : `The compiler left no source map for the creation code of ${c.name}.` }
}

/** What `vm.deployCode` was given: `src/A.sol:A`, `A.sol`, or the path of an artifact. */
function byPath(path: string, contracts: Contract[]): Contract | undefined {
  let [file, name] = path.split(':')
  if (/^\d/.test(name ?? '')) name = ''
  if (file.endsWith('.json')) {
    const parts = file.split('/')
    name ||= parts.pop()!.split('.')[0]
    file = parts.pop() ?? ''
  }
  name ||= file.split('/').pop()!.replace(/\.sol$/, '')
  const hits = contracts.filter((c) => c.name === name && (!file.endsWith('.sol') || `/${c.source}`.endsWith(`/${file}`)))
  const own = hits.filter((c) => !c.lab)
  const best = own.length ? own : hits
  return new Set(best.map((c) => c.source)).size === 1 ? best[0] : undefined
}

export interface Known { memory: boolean; contracts: Contract[]; /** Some are from an experiment, which has no creation code. */ imported?: boolean }

/** Says for each CREATE frame which contract it constructs, or why that is not known. */
export function findCreations({ frames, steps }: Analysis, { memory, contracts, imported }: Known) {
  const unknown = `The init code run here does not match any contract in this project or the labs${imported ? '; an imported experiment carries no creation code' : ''}.`
  // A factory often creates the same thing many times.
  const seen = new Map<Hex, Creation>()
  const match = (init: Hex): Creation => {
    const hits = matchCreation(init, contracts)
    if (hits.length === 1) return found(hits[0], init.slice(2 + hits[0].bytecode.replace(/^0x/, '').length))
    return { why: hits.length ? `${hits.map((c) => c.name).join(' and ')} have the same creation code, so which source this is cannot be told.` : unknown }
  }
  const deployed = (f: Frame): Creation => {
    const call = steps[f.callStep]
    if (!memory || !call.memory) return { why: NO_MEMORY }
    try {
      const data = memSlice(call, top(call, 3), top(call, 4), 1 << 19)
      const { args = [] } = decodeFunctionData({ abi: DEPLOY_CODE, data })
      const inputs = (DEPLOY_CODE as readonly AbiFunction[]).find((i) => toFunctionSelector(i) === data.slice(0, 10))!.inputs
      // The constructor's arguments are the only `bytes`, and a salt the only `bytes32`.
      const packed = inputs[1]?.type === 'bytes' ? (args[1] as Hex).slice(2) : ''
      if (inputs.some((i) => i.type === 'bytes32')) f.type = 'CREATE2'
      const c = byPath(args[0] as string, contracts)
      if (!c) return { why: unknown }
      // What Forge deploys is the artifact's code with the arguments behind it.
      if (/^0x[0-9a-f]+$/i.test(c.bytecode)) f.input = `${c.bytecode}${packed}` as Hex
      return found(c, packed)
    } catch {
      return { why: unknown }
    }
  }
  for (const f of frames) {
    if (!f.type.startsWith('CREATE')) continue
    if (f.cheat) f.creation = deployed(f)
    else if (f.input === undefined) f.creation = { why: NO_MEMORY }
    else {
      if (!seen.has(f.input)) seen.set(f.input, match(f.input))
      f.creation = seen.get(f.input)
    }
  }
}

/** The code `s` is in: of its address, or while a constructor runs, of the init code. */
export function codeAt(run: Analysis, s: Step, deployed: (s: Step) => Contract | undefined): Contract | undefined {
  const f = run.frames[run.frameOf[s.index]]
  return f.creation ? f.creation.code : deployed(s)
}

/**
 * The contract and pc whose source belongs on screen at step `i`. Code that the compiler adds has no line:
 * there the last one of the same call stays, and is `stale`.
 */
export function sourceAt(run: Analysis, i: number, deployed: (s: Step) => Contract | undefined, own: (c: Contract, pc: number) => boolean, mapped: (c: Contract, pc: number) => boolean) {
  const contract = codeAt(run, run.steps[i], deployed)
  if (!contract) return { contract, pc: run.steps[i].pc, stale: false }
  const k = sourceStep(run, i, (s) => own(contract, s.pc))
  const frame = run.frameOf[i]
  for (let n = k; n >= run.frames[frame].start; n--) if (run.frameOf[n] === frame && mapped(contract, run.steps[n].pc)) return { contract, pc: run.steps[n].pc, stale: n !== k }
  return { contract, pc: run.steps[k].pc, stale: false }
}

/** `new Vault(1, 2)`. A name the user or the chain has for the address goes before the contract's. */
export function creationName(f: Frame, labels: Record<string, { name: string }>, other: string, short = (a: string) => a): string {
  const given = f.storageAddress ? nameOf(labels, f.storageAddress) : undefined
  const name = f.creation?.name
  return `new ${given ?? name ?? other}${name ? `(${f.creation!.args?.map(short).join(', ') ?? '…'})` : ''}`
}
