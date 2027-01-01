// The debugger's variables, by name. Foundry's own debugger knows them; it is asked step by step.
import { useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { call } from '../backend'
import { useLabels } from '../components/labels'
import { Button, cx, ErrorBox, Hash, Input } from '../components/ui'
import { rpc, stateDiff } from '../lib/chain'
import { errText, int } from '../lib/format'
import { nameOf } from '../lib/names'
import { declared, type Declared } from '../lib/solidity'
import { debug, get, reviewTrust, useStore } from '../store'
import type { Contract } from '../types'
import { codeAt } from './dbg-creation'
import type { useContracts } from './dbg-names'
import type { Run } from './dbg-load'
import { preimages } from './dbg-trace'
import { apart, changed, entries, numbers, parting, sentence, shown, sorted, undo, type Answer, type Compiled, type Variable } from './dbg-vars-model'

type Names = ReturnType<typeof useContracts>

/** Why a run has no variables to show, if it has none. */
export function noVariables(run: Run, names: Names, project: boolean): string | undefined {
  const { kind } = run.target
  if (kind === 'code') return 'Bytecode has no variables.'
  if (kind === 'test') return
  if (!project) return 'Variables are read with the source of a project. Open the one that this contract comes from.'
  // The app's own labs are not part of it, nor is what an experiment brought along.
  if (names.known && !run.frames.some((f) => { const c = f.creation?.code ?? names.contract(f.codeAddress); return c && !c.lab && !c.embedded })) return 'None of this code comes from the open project, so there is no source to read variables with.'
}

/** Transactions of a block whose changes are undone for a call in the place of an earlier one. */
const MOST = 50
/** What `cast call` needs to do what a simulated call did. It starts at the end of a block, so what came after the call's place there is undone. */
async function simulated(run: Run) {
  const { target, from, to, input, value, gasLimit, block, place } = run, terms = place?.terms
  if (terms?.authorizationList) throw new Error('The original transaction gave accounts code (EIP-7702). Foundry cannot be told of that for a changed one, so there are no variables.')
  const later = place ? (await rpc<{ transactions: `0x${string}`[] }>('eth_getBlockByNumber', place.block, false)).transactions.slice(Number(place.index)) : []
  if (later.length > MOST) throw new Error(`${int(later.length)} transactions of the block come after the place of this call. To read variables there, all they changed would have to be undone, and that is done for up to ${MOST}.`)
  const accounts = undo(await Promise.all(later.map(stateDiff)))
  if (target.kind === 'call' && target.code && to) {
    const at = accounts.find((a) => a.address.toLowerCase() === to.toLowerCase())
    if (at) at.code = target.code
    else accounts.push({ address: to, code: target.code, storage: [] })
  }
  const most = terms?.maxFeePerGas ?? terms?.gasPrice
  return {
    from, to, data: input, block: Number(block), value: value.toString(), gas: gasLimit && BigInt(gasLimit).toString(), accounts,
    fees: most && [most, terms?.maxPriorityFeePerGas ?? most].map((v) => BigInt(v).toString()),
  }
}

/** `parts`: from that step on, what Foundry ran is not the run on screen. -1 if it is. */
type Session = { state: 'starting' } | { state: 'open'; id: number; compiled: Compiled; parts: number } | { state: 'failed'; message: string; detail?: string }
/** Also after the page was loaded again, so that no earlier session has the same. */
let ids = Date.now()

/** One session while the run is on screen. `number` are its steps, counted over the whole run. */
function useSession(run: Run, wanted: boolean, number: number[]) {
  const [session, setSession] = useState<Session>({ state: 'starting' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!wanted) return
    const id = ++ids, { target, test } = run
    let current = true
    // Steps in a row are one stretch.
    const shown = number.flatMap((n, k) => (n - 1 === number[k - 1] ? [] : [k])).map((k, n, all) => [number[k], number[(all[n + 1] ?? number.length) - 1]])
    const start = async () => {
      const request = target.kind === 'tx' ? { hash: target.hash } : target.kind === 'test' ? { ...target.opts, fuzzSeed: test?.fuzzSeed ?? target.opts.fuzzSeed } : { call: await simulated(run) }
      if (current) return call<{ compiled: Compiled; steps: string }>('vars.start', { ...request, id, shown })
    }
    setSession({ state: 'starting' })
    start().then(
      (r) => current && r && setSession({ state: 'open', id, compiled: r.compiled, parts: parting(run.steps, r.steps) }),
      (e) => current && setSession({ state: 'failed', message: errText(e), detail: (e as { detail?: string }).detail }),
    )
    return () => {
      current = false
      void call('vars.stop', { id }).catch(() => {})
    }
  }, [run, wanted, attempt, number])
  return { session, fail: (message: string) => setSession({ state: 'failed', message }), retry: () => setAttempt((n) => n + 1) }
}

/** The state variables that the project's own code declares for a contract: those of the contract itself, then those of its bases, the nearest first. */
async function declaredFor(c: Contract, texts: Record<string, string> = {}): Promise<string[] | undefined> {
  const files = new Map<string, Promise<Declared[]>>()
  const read = (path: string) => {
    if (!files.has(path)) files.set(path, (path in texts ? Promise.resolve(texts[path]) : call<string>('project.read', { path })).then(declared, () => []))
    return files.get(path)!
  }
  const out: string[] = [], seen = new Set<string>()
  const visit = async (name: string, file: string): Promise<void> => {
    if (seen.has(name)) return
    const here = (await read(file)).find((d) => d.name === name)
    // Contracts of libraries are not among these.
    const path = here ? file : get().contracts.find((x) => x.name === name)?.source
    const d = here ?? (path ? (await read(path)).find((d) => d.name === name) : undefined)
    if (!d) return
    seen.add(name)
    out.push(...d.state)
    for (const base of [...d.bases].reverse()) await visit(base, path!)
  }
  await visit(c.name, c.source)
  return seen.size ? out : undefined
}
function useDeclared(contract: Contract | undefined, texts?: Record<string, string>) {
  const [found, setFound] = useState<{ of?: Contract; names?: string[] }>({})
  useEffect(() => {
    let live = true
    if (contract) void declaredFor(contract, texts).then((names) => live && setFound({ of: contract, names }))
    return () => void (live = false)
  }, [contract, texts])
  return found.of === contract ? found.names : undefined
}

/** What Foundry sees otherwise in a call that is not mined. */
const OTHERWISE: Record<string, string> = {
  GASLIMIT: 'For a simulated call, Foundry takes the gas limit of the call for that of the block.',
  BALANCE: 'Foundry does not take the price of the gas from the sender beforehand, as the node does.',
  GAS: 'Without a gas limit, Foundry gives a call another amount of gas than the node. With one, under Edit and re-run, it is the same.',
}

/** What to look up besides, kept while the app runs. */
const useLooks = create<{ names: string[] }>(() => ({ names: [] }))

interface Seen { k: number; answer: Answer }

export function VarsView({ run, k, names, texts }: { run: Run; /** The step to read them at: one that belongs to a line, or what is on the stack may be no variable. */ k: number; names: Names; /** The sources as they were when it ran. */ texts?: Record<string, string> }) {
  const project = useStore((s) => !!s.project)
  const strange = useStore((s) => s.trust?.trusted === false)
  const why = noVariables(run, names, project)
  // What compiles the project does not begin by itself in one that is not trusted.
  // Somebody else's node answers a request for every piece of state that the block needs up to there.
  const costly = useStore((s) => s.node.running && !s.node.managed) && !!run.place
  const [agreed, setAgreed] = useState(false)
  useEffect(() => setAgreed(false), [run])
  const wanted = !why && !strange && !!names.known && (!costly || agreed)
  const number = useMemo(() => numbers(run.steps, run.test?.first), [run])
  const { session, fail, retry } = useSession(run, wanted, number)
  const looks = useLooks((s) => s.names)
  const [seen, setSeen] = useState<Seen>()
  const [before, setBefore] = useState<Seen>()
  const id = session.state === 'open' ? session.id : undefined
  const hashes = useMemo(() => preimages(run.steps), [run])
  const contractAt = (k: number) => codeAt(run, run.steps[k], (s) => names.contract(s.codeAddress))
  const layout = contractAt(k)?.storageLayout ?? undefined
  const own = useDeclared(contractAt(seen?.k ?? k), texts)
  const inMappings = useMemo(() => entries(layout, hashes), [layout, hashes])

  // One question at a time. While it is answered, only the latest step waits.
  const next = useRef<{ id: number; k: number; print: string[] }>(undefined)
  const busy = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => void (alive.current = false) }, [])
  useEffect(() => { setSeen(undefined); setBefore(undefined) }, [id])
  useEffect(() => {
    if (id === undefined) return
    next.current = { id, k, print: [...new Set([...inMappings, ...looks])] }
    if (busy.current) return
    busy.current = true
    void (async () => {
      while (next.current && alive.current) {
        const q = next.current
        next.current = undefined
        try {
          const answer = await call<Answer | null>('vars.at', { id: q.id, step: number[q.k], print: q.print })
          if (!alive.current || next.current) continue
          if (!answer) { retry(); continue }
          setSeen((old) => { if (old && old.k !== q.k) setBefore(old); return { k: q.k, answer } })
        } catch (e) {
          if (alive.current && (e as { kind?: string }).kind !== 'cancelled' && !next.current) fail(errText(e))
        }
      }
      busy.current = false
    })()
  }, [id, k, inMappings, looks, number])

  if (why) return <p className="dbg-none">{why}</p>
  if (strange) return <div className="pad stack"><p className="muted">To read variables, Foundry compiles the project, and you have not said that you trust it.</p><div className="row"><Button small onClick={reviewTrust}>Review</Button></div></div>
  if (costly && !agreed) return <div className="pad stack"><p className="muted">To read variables, Foundry runs this again at its place in the block. That takes many requests to the attached node.</p><div className="row"><Button small onClick={() => setAgreed(true)}>Read variables</Button></div></div>
  if (session.state === 'failed') return <div className="pad stack"><ErrorBox error={session.message} detail={session.detail} /><div className="row"><Button small icon="refresh" onClick={retry}>Try again</Button></div></div>
  if (session.state === 'starting' || !seen) return <p className="dbg-none" role="status"><span className="spinner" /> Foundry’s debugger is running {run.test ? 'the test' : run.target.kind === 'call' ? 'the call' : 'the transaction'} again to read the variables…</p>

  const { answer } = seen, at = answer.at, { parts } = session
  if (!at || (parts >= 0 && seen.k >= parts)) {
    const after = run.steps[parts - 1]?.op
    return (
      <p className="dbg-none">
        Foundry ran this a second time to read the variables, and that run went another way than the one shown{after && <>, from step {int(parts + 1)} on, after <code>{after}</code></>}. So its values are left out.{' '}
        {(run.target.kind === 'call' && OTHERWISE[after]) || `This happens when the source was changed since, or when ${run.test ? 'a test depends on something that changes, such as a fork that moves on' : 'the chain is not as it was'}.`}
      </p>
    )
  }

  const { known, untouched } = sorted(answer)
  const near = before && run.frameOf[before.k] === run.frameOf[seen.k] ? before : undefined
  const sameFunction = near?.answer.at?.function === at.function
  const newLocals = changed(sameFunction ? near!.answer.seen.locals : [], answer.seen.locals)
  const newState = changed(near ? sorted(near.answer).known : [], known)
  const [mine, theirs] = own ? apart(known, (v) => v.name, own) : [known, []]
  const asked = looks.map((name) => answer.printed.find((p) => p.name === name)).filter((p) => p && !known.some((v) => v.name === p.name)) as Answer['printed']
  const compiled = run.test?.compiled ?? session.compiled
  const contract = contractAt(seen.k)
  const waiting = own ? apart(untouched, (n) => n, own).flat() : untouched
  return (
    <div className="dbg-vars">
      <Caveat run={run} compiled={compiled} />
      <h4>{at.function ? <>Local, in <code>{at.function}</code></> : 'Local'}</h4>
      {answer.seen.locals.length > 0 ? <List of={answer.seen.locals} marked={newLocals} /> : <p className="dbg-none">{compiled.viaIr ? 'Not known in code that is compiled via IR.' : sentence(answer.seen.why ?? 'none here')}</p>}
      <h4>State{contract && <> of {contract.name}</>}</h4>
      {mine.length > 0 ? <List of={mine} marked={newState} /> : <p className="dbg-none">{answer.seen.state.length ? `None${theirs.length ? ' of its own' : ''} has been read or written so far.` : 'None.'}</p>}
      {theirs.length > 0 && <><h4>State from libraries</h4><List of={theirs} marked={newState} /></>}
      {waiting.length > 0 && known.length > 0 && <p className="dbg-sub">Not read or written so far: {waiting.length > 12 ? `${waiting.slice(0, 12).join(', ')} and ${waiting.length - 12} more` : waiting.join(', ')}.</p>}
      {answer.seen.notes.map((n) => <p key={n} className="dbg-sub">{n}</p>)}
      <LookUp />
      {asked.length > 0 && (
        <ul className="dbg-looks">
          {asked.map((p) => <li key={p.name}>{p.found ? <Row v={p.found} /> : <><code>{p.name}</code> <span className="muted">{p.why ? sentence(p.why) : 'Not found here.'}</span></>}</li>)}
        </ul>
      )}
    </div>
  )
}

/** With the optimizer, values can be behind, and a value that is wrong without a word would be worse than none. */
function Caveat({ run, compiled }: { run: Run; compiled: Compiled }) {
  const { target, test } = run
  const again = (plain: boolean) => target.kind === 'test' && debug({ ...target, phase: test?.phase, opts: { ...target.opts, fuzzSeed: test?.fuzzSeed ?? target.opts.fuzzSeed, plain } })
  if (target.kind === 'test' && target.opts.plain) return <p className="dbg-sub">Compiled without the optimizer, so gas and opcodes are not those of your settings. <button type="button" className="dbg-link" onClick={() => again(false)}>Use my settings</button></p>
  if (!compiled.optimizer && !compiled.viaIr) return null
  return (
    <p className="dbg-sub">
      {compiled.viaIr ? 'Your settings compile via IR, and then nobody can tell where local variables are.' : 'The optimizer is on, so a value may be a little behind.'}
      {target.kind === 'test' && <> <button type="button" className="dbg-link" onClick={() => again(true)}>Run without it</button></>}
    </p>
  )
}

function List({ of, marked }: { of: Variable[]; marked: Set<string> }) {
  return (
    <table className="table">
      <thead className="visually-hidden"><tr><th>Name and type</th><th>Value</th></tr></thead>
      <tbody>{of.map((v) => <tr key={v.name + v.place} className={cx(marked.has(v.name) && 'changed')}><td title={v.place ?? undefined}><b>{v.name}</b><small>{v.type}<Whose name={v.name} /></small></td><td><Value of={v} />{marked.has(v.name) && <span className="visually-hidden"> changed</span>}</td></tr>)}</tbody>
    </table>
  )
}
const Row = ({ v }: { v: Variable }) => <><code>{v.name}</code> = <Value of={v} /> <small className="muted">{v.type}</small></>

/** Who the addresses in the keys of a mapping belong to. */
function Whose({ name }: { name: string }) {
  const labels = useLabels()
  const known = [...name.matchAll(/\[(0x[0-9a-f]{40})\]/gi)].flatMap(([, a]) => nameOf(labels, a) ?? [])
  return known.length ? <> · {known.join(', ')}</> : null
}

function Value({ of: v }: { of: Variable }) {
  const labels = useLabels()
  const { text, real } = shown(v.value)
  if (!real) return <span className="muted">{text}</span>
  return /^0x[0-9a-f]{40}$/i.test(text) && labels[text.toLowerCase()] ? <Hash value={text} /> : <code>{text}</code>
}

function LookUp() {
  const looks = useLooks((s) => s.names)
  const [text, setText] = useState('')
  const add = () => {
    const name = text.trim()
    if (name) useLooks.setState({ names: [...new Set([...looks, name])] })
    setText('')
  }
  return (
    <form className="dbg-lookup" onSubmit={(e) => { e.preventDefault(); add() }}>
      <Input aria-label="Look up a variable" placeholder="Look up: balanceOf[0x…], list[0], p.x" value={text} onValue={setText} />
      <Button small type="submit" disabled={!text.trim()}>Add</Button>
      {looks.length > 0 && <Button small kind="ghost" onClick={() => useLooks.setState({ names: [] })}>Clear</Button>}
    </form>
  )
}
