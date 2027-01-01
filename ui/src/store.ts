import type { Hex } from 'viem'
import { create } from 'zustand'
import { call, confirmation, connectEvents, guardClose, on, quit, request, trust, type Consent } from './backend'
import labs from './lab/artifacts.json'
import accounts from './lab/accounts.json'
import { buildText, type LastBuild } from './lib/build-state'
import { completed, have, type Build, type Built, type Sent } from './lib/built'
import { errText } from './lib/format'
import { add, type Message, type MessageKind, type Toast } from './lib/messages'
import { append } from './lib/tail'
import { declaration } from './lib/evm'
import type { Contract, TxRequest } from './types'

export interface Project { root: string; name: string; src: string; test: string }
/** What a project may do beyond what every Solidity project does. The kinds are in crates/core/src/trust.rs. */
export interface Power { kind: string; value: string }
export interface TrustStatus { root: string; trusted: boolean; powers: Power[] }
export interface Label { name: string; /** Artifact name. */ contract?: string; /** It is the built-in version, which a project contract may share its name with. */ lab?: boolean; /** The user set it, so recognising the code does not replace it. */ kept?: boolean }
export interface Diagnostic { severity: string; code?: string; message: string; formatted?: string; file?: string; line?: number; column?: number; /** In bytes. */ length?: number }
/** A node the app did not start. `test` is what its client says: Anvil, Hardhat or Ganache. */
export interface Attached { id: number; chainId: number | null; client: string; host: string; test: boolean }
export interface NodeStatus { running: boolean; managed: boolean; url: string | null; config: Record<string, unknown> | null; attached?: Attached | null }
/** The data of a refused send, see crates/core/src/attached.rs. */
export interface Unconfirmed extends Omit<Attached, 'id'> {
  attachment: number
  rememberable: boolean
  method: string
  command?: string
  from?: Hex | null
  to?: Hex | null
  value?: string | null
  data?: Hex | null
  gas?: string | null
  gasPrice?: string | null
  maxFeePerGas?: string | null
  raw?: Hex
  params?: string
}
export type SendQuestion = Unconfirmed & { seq: number; answer: (c: Consent | null) => void }
export interface Job { id: number; tool: string; args: string[]; /** Names of the settings it got through its environment. */ set?: string[]; lines: { stream: string; line: string }[]; /** Earlier lines that were not kept. */ skipped?: number; code?: number; cancelled?: boolean; ms?: number }
/** What the app asks Forge for itself, before it does what the user wants. */
export const isHelper = (j: Job) => isEarly(j) || (j.tool === 'forge' && /^(config --json$|test --list --json( |$))/.test(j.args.join(' ')))
/** A debug run that nobody has asked for yet. How it ends is of no interest. */
export const isEarly = (j: Job) => !!j.set?.includes('STUDIO_EARLY')
export interface TestRun { at: number; label: string; opts: Record<string, unknown>; ms: number; result: Record<string, any>; /** By which the core finds the calls of its tests, as long as it is the last run. */ traces?: number; /** It forked a chain whose rules are newer than those it ran under. */ rules?: { chain: string; run: string } }
/** What the debugger shows: a mined transaction, a simulated call, bare bytecode, or a Forge test. */
export type DebugTarget =
  /** `end`: of a trace too long to show whole, the end, which a failed one shows anyway. */
  | { kind: 'tx'; hash: Hex; end?: boolean }
  | { kind: 'call'; request: TxRequest; code?: Hex }
  | { kind: 'code'; asm: string; calldata?: Hex; value?: Hex }
  /**
   * `opts` select one test; `phase` one of its outermost calls, the last if absent. `open`: a test the app wrote
   * itself is shown at the last call but `skip` of this contract, and not where it fails.
   */
  | { kind: 'test'; name: string; opts: Record<string, unknown>; labels: Record<string, Label>; phase?: number; open?: { contract: string; skip: number } }
export type ProblemsTab = 'problems' | 'messages' | 'output' | 'log'
export type Workspace = 'develop' | 'observe' | 'simulate' | 'test' | 'bitcoin' | 'learn'

interface State {
  ready: boolean
  project: Project | null
  contracts: Contract[]
  /** What some of them were compiled to besides: see `Built`. */
  others: Contract[]
  /** From a loaded experiment; used like the project's own. */
  imported: Contract[]
  /** By `Contract.build`. */
  builds: Record<string, Build>
  diagnostics: Diagnostic[]
  building: boolean
  lastBuild: LastBuild
  /** Bumped when files may have changed on disk. */
  fsVersion: number
  node: NodeStatus
  head: { number: Hex; hash: Hex; timestamp: Hex } | null
  accounts: Hex[]
  /** Raised when the node's state may have changed without a new head. */
  chainVersion: number
  /** forge-std's `Vm` interface, to decode cheatcode calls in test traces. */
  cheatcodes: Contract | null
  /** By lower-case address. Only accounts of the connected chain belong here. */
  labels: Record<string, Label>
  jobs: Job[]
  nodeLog: string[]
  runs: TestRun[]
  selectedTx: Hex | null
  selectedContract: string | null
  debugTarget: DebugTarget | null
  reveal: { path: string; line: number; at: number } | null
  workspace: Workspace
  /** The panels that can be seen. Others run on, and need not show what is new before that. */
  shown: string[]
  focusPanel: { id: string; at: number } | null
  /** Files with unsaved edits, reported by the editor. */
  unsaved: string[]
  /** Something that would drop unsaved edits, waiting for the user's decision. */
  leaving: { action: string; go: () => Promise<unknown> } | null
  toasts: Toast[]
  /** The last ones, also those that are gone from the screen. */
  messages: Message[]
  problemsTab: ProblemsTab
  /** Of the open project. */
  trust: TrustStatus | null
  trustQuestion: (TrustStatus & { answer: (yes: boolean) => void }) | null
  sendQuestion: SendQuestion | null
}

const lab = { contracts: { ...labs.contracts, ...accounts.contracts }, sources: { ...labs.sources, ...accounts.sources } }
export const LAB: Contract[] = Object.entries(lab.contracts).map(([name, c]) => ({ name, ...c, lab: true }) as unknown as Contract)
export const labContract = (name: string) => LAB.find((c) => c.name === name) as Contract
export const labSource = (c: Contract) => (lab.sources as Record<string, string>)[c.source]
/** Empty for a contract that is not built in. */
export const labDeclaration = (c: Contract) => (c.lab ? declaration(labSource(c), c.name) : '')

export const useStore = create<State>(() => ({
  ready: false,
  project: null,
  contracts: [],
  others: [],
  imported: [],
  builds: {},
  diagnostics: [],
  building: false,
  lastBuild: { state: 'never' },
  fsVersion: 0,
  node: { running: false, managed: false, url: null, config: null },
  head: null,
  accounts: [],
  chainVersion: 0,
  cheatcodes: null,
  labels: {},
  jobs: [],
  nodeLog: [],
  runs: [],
  selectedTx: null,
  selectedContract: null,
  debugTarget: null,
  reveal: null,
  workspace: 'develop',
  shown: [],
  focusPanel: null,
  unsaved: [],
  leaving: null,
  toasts: [],
  messages: [],
  problemsTab: 'problems',
  trust: null,
  trustQuestion: null,
  sendQuestion: null,
}))
export const set = useStore.setState
export const get = useStore.getState

let toastId = 0
/** An error stays until it is dismissed; see `lib/messages.ts` for `topic` and repeated ones. */
export function toast(kind: MessageKind, text: string, detail?: string, action?: Toast['action'], topic?: string) {
  const id = ++toastId
  set((s) => add(s, { id, at: Date.now(), kind, text, detail, action, topic }))
}
export const dismissToast = (id: number) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
const dismissTopic = (topic: string) => set((s) => ({ toasts: s.toasts.filter((t) => t.topic !== topic) }))
/** Shows why something did not happen. What the user has stopped or not allowed is no error. */
export function showFailure(e: unknown, topic?: string) {
  const { kind, detail } = e as { kind?: string; detail?: string }
  toast(['cancelled', 'untrusted', 'unconfirmed'].includes(kind ?? '') ? 'note' : 'error', errText(e), detail, undefined, topic)
}

/** Runs an action, turning a failure into a toast. Use for fire-and-forget buttons. */
export async function guard<T>(f: () => Promise<T>): Promise<T | undefined> {
  try {
    return await f()
  } catch (e) {
    showFailure(e)
  }
}

export const shared = {
  /** Every contract we can decode against: the open project first, then the built-in labs. */
  known: (): Contract[] => [...get().contracts, ...get().imported, ...LAB],
  /** The same with everything that each was compiled to, for finding one by its code. */
  compiled: (): Contract[] => [...get().contracts, ...get().others, ...get().imported, ...LAB],
  find: (name?: string | null) => (name ? shared.known().find((c) => c.name === name) : undefined),
  /** The artifact behind a label. */
  of: (l?: Label): Contract | undefined =>
    !l?.contract ? undefined
      : l.contract === 'Vm' ? get().cheatcodes ?? undefined
      : shared.known().find((c) => c.name === l.contract && !!c.lab === !!l.lab) ?? shared.find(l.contract),
}

// ---- navigation ----

/** Which workspace a panel lives in by default. */
export const HOME: Record<string, Workspace> = {
  explorer: 'develop', home: 'develop', editor: 'develop', problems: 'develop', terminal: 'develop', chisel: 'develop', interact: 'develop', docs: 'develop', settings: 'develop', architecture: 'develop', cast: 'develop',
  chain: 'observe', transaction: 'observe', debugger: 'observe', compare: 'observe', storage: 'observe', opcodes: 'observe',
  node: 'simulate', defi: 'simulate', notebook: 'observe',
  tests: 'test', gas: 'test', coverage: 'test', security: 'test', audit: 'test',
  learn: 'learn', challenges: 'learn', consensus: 'learn',
  networks: 'simulate',
  bitcoin: 'bitcoin', 'btc-build': 'bitcoin', 'btc-script': 'bitcoin', 'btc-locks': 'bitcoin',
  plugins: 'develop',
}
/** Opens a panel where the user is, or in the workspace that is named, which is then shown. There is one of each, so it leaves the place it had. */
export function openPanel(id: string, workspace: Workspace = get().workspace) {
  set({ workspace, focusPanel: { id, at: Date.now() } })
}
export function openProblems(problemsTab: ProblemsTab = 'problems') {
  set({ problemsTab })
  openPanel('problems')
}
export function openTx(hash: Hex) {
  set({ selectedTx: hash })
  openPanel('transaction')
}
export function debug(target: DebugTarget) {
  set({ debugTarget: target })
  openPanel('debugger')
}
export function openFile(path: string, line = 1) {
  set({ reveal: { path, line, at: Date.now() } })
  openPanel('editor')
}
export const labelFor = (name: string, contract?: Pick<Contract, 'name' | 'lab'>): Label => ({ name, contract: contract?.name, lab: contract?.lab })
export const labelAddress = (address: string, name: string, contract?: Pick<Contract, 'name' | 'lab'>, kept?: boolean) =>
  set((s) => ({ labels: { ...s.labels, [address.toLowerCase()]: { ...labelFor(name, contract), ...(kept && { kept }) } } }))

// ---- what the node holds ----

export const chainChanged = () => set((s) => ({ chainVersion: s.chainVersion + 1 }))
/** Changes when what a view has read from the chain may be out of date. Views that show the chain as it is now watch this. */
export const useChainState = () => useStore((s) => `${s.head?.hash}:${s.chainVersion}`)

let looking: ReturnType<typeof setTimeout>
/**
 * For when the user looks at a panel or the window again: a terminal or a plugin may have changed the
 * chain meanwhile. Several of these at once make one read.
 */
export function lookAgain() {
  clearTimeout(looking)
  looking = setTimeout(chainChanged, 100)
}

// ---- project ----

export const refreshFiles = () => set((s) => ({ fsVersion: s.fsVersion + 1 }))

/** Reads what the last build or test run has compiled. If that is what is here already, nothing is drawn anew. */
export async function loadContracts() {
  const had = get(), sent = await call<Sent>('contracts.list', { have: have(had) })
  // Another project has been opened meanwhile.
  if (get().project?.root === had.project?.root) adoptContracts(completed(sent, had))
}
export function adoptContracts({ contracts, others, builds, cheatcodes }: Built) {
  const now = get()
  if (contracts !== now.contracts || others !== now.others || builds !== now.builds || cheatcodes !== now.cheatcodes) set({ contracts, others, builds, cheatcodes })
}

/** Lets the editor save on behalf of the unsaved-changes dialog without the store importing it. */
export const editorHooks = { saveAll: async () => {}, format: async (_path: string) => {} }
/** Writes down what belongs to the open project and has not been saved yet. */
export const beforeLeaving = new Set<() => Promise<unknown>>()
/** Runs `go`, after asking what to do about unsaved edits if there are any. */
export async function leave(action: string, go: () => Promise<unknown>) {
  await Promise.all([...beforeLeaving].map((f) => f()))
  if (get().unsaved.length) set({ leaving: { action, go } })
  else await go()
}

export const openProject = (path: string) => leave('Open the other project', async () => adoptProject(await call<Project>('project.open', { path })))
/** A test on screen in the debugger belongs to the project that is going away. */
const dropTest = () => get().debugTarget?.kind === 'test' && set({ debugTarget: null })
export async function adoptProject(project: Project) {
  dropTest()
  dismissTopic('build')
  set({ project, trust: null, contracts: [], others: [], builds: {}, diagnostics: [], lastBuild: { state: 'never' }, runs: [], reveal: null })
  refreshFiles()
  await readTrust()
  await loadContracts().catch(() => {})
}
/** Whether the open project may run programs. Its settings can have changed since the last time. */
export async function readTrust(): Promise<TrustStatus | null> {
  const status = await call<TrustStatus>('project.powers').catch(() => null)
  if (status?.root === get().project?.root) set({ trust: status })
  return status
}

let asking: Promise<boolean> | null = null
/** When the last no was said. For a moment it covers whatever else the same action has tried. */
let refused = 0
/** When the last yes was said. Waiting for it is not part of what took time. */
let agreed = 0
/** Several things can be refused at once, and for one press of a button. They share one answer. */
trust.ask = (e) => {
  if (Date.now() - refused < 1000) return Promise.resolve(false)
  const status = e.data as TrustStatus
  asking ??= new Promise<boolean>((answer) => set({ trust: status, trustQuestion: { ...status, answer } })).finally(() => {
    asking = null
    set({ trustQuestion: null })
  })
  return asking
}
/** Puts the question without anything having been refused. */
export async function reviewTrust() {
  refused = 0
  const status = await readTrust()
  if (status) await trust.ask({ data: status } as never)
}
export async function answerTrust(yes: boolean) {
  const q = get().trustQuestion
  if (!q) return
  try {
    if (yes) agreed = Date.now()
    if (yes) set({ trust: await call<TrustStatus>('project.trust', { root: q.root, powers: q.powers }) })
    else refused = Date.now()
    q.answer(yes && !!get().trust?.trusted)
  } catch (e) {
    q.answer(false)
    toast('error', errText(e))
  }
}

/** Sends are asked about one after the other, never together. */
let questions: Promise<unknown> = Promise.resolve()
let asked = 0
let refusals = 0
/** The attachment the user does not want to be asked about again. */
let remembered = 0
confirmation.ask = (e) => {
  const q = e.data as Unconfirmed
  const before = refusals
  const turn = questions.then(() => {
    // A no also answers what was waiting behind it, and a question about a node that is gone says nothing.
    if (before !== refusals || get().node.attached?.id !== q.attachment) return null
    if (q.rememberable && remembered === q.attachment) return { confirmed: q.attachment }
    return new Promise<Consent | null>((answer) => set({ sendQuestion: { ...q, seq: ++asked, answer } }))
  })
  questions = turn
  return turn
}
export function answerSend(yes: boolean, remember = false) {
  const q = get().sendQuestion
  if (!q) return
  set({ sendQuestion: null })
  if (!yes) refusals++
  else if (remember) remembered = q.attachment
  q.answer(yes ? { confirmed: q.attachment, remember } : null)
}

export const closeProject = () => leave('Close the project', async () => {
  await call('project.close')
  dropTest()
  dismissTopic('build')
  set({ project: null, trust: null, contracts: [], others: [], builds: {}, diagnostics: [], lastBuild: { state: 'never' }, runs: [], reveal: null })
})

/** Automatic builds are not asked for, so they do not put the question of trust either. */
export async function build(force = false, automatic = false): Promise<boolean> {
  if (get().building) return false
  if (!automatic) refused = 0 // whoever presses Build wants to be asked
  const root = get().project?.root
  const started = Date.now()
  set({ building: true })
  try {
    const { ok, diagnostics } = await (automatic ? request : call)<{ ok: boolean; diagnostics: Diagnostic[] }>('forge.build', { force })
    if (get().project?.root !== root) return false
    const at = Date.now(), ms = at - Math.max(started, agreed)
    const error = diagnostics.find((d) => d.severity === 'error')
    if (ok) {
      set({ diagnostics, lastBuild: { state: 'ok', at, ms } })
      dismissTopic('build')
      if (!(await guard(async () => (await loadContracts(), true)))) return false
    } else if (error) {
      set({ diagnostics, lastBuild: { state: 'errors', at, ms } })
      toast('error', `Build failed: ${error.message}`, undefined, undefined, 'build')
    } else {
      const message = 'Forge reports no error, and yet the build failed. If foundry.toml sets `deny`, a warning is enough.'
      set({ diagnostics, lastBuild: { state: 'failed', at, message } })
      toast('error', message, undefined, undefined, 'build')
    }
    return ok
  } catch (e) {
    if (get().project?.root !== root) return false
    const { kind, detail } = e as { kind?: string; detail?: string }
    if (kind === 'untrusted' && automatic) {
      set({ trust: (e as { data?: unknown }).data as TrustStatus })
      toast('note', 'Saved, not built: you have not said that you trust this project. Press Build to decide.', undefined, undefined, 'build')
      return false
    }
    // Stopped or not allowed: what the build before it found still holds.
    if (kind !== 'cancelled' && kind !== 'untrusted') set({ diagnostics: [], lastBuild: { state: 'failed', at: Date.now(), message: errText(e), detail, kind } })
    showFailure(e, 'build')
    return false
  } finally {
    set({ building: false })
  }
}
const countErrors = (s: State) => s.diagnostics.filter((d) => d.severity === 'error').length
/** What there is to say about the project's build now. */
export function useBuild() {
  const building = useStore((s) => s.building)
  const last = useStore((s) => s.lastBuild)
  const errors = useStore(countErrors)
  return buildText(building, last, errors)
}

// ---- boot ----

export async function boot() {
  // The last ones, and every one that still runs: it has to stay possible to stop it.
  on('job:start', (j) => set((s) => ({ jobs: [...s.jobs.filter((x, i, all) => x.code === undefined || i >= all.length - 49), { ...j, lines: [] }] })))
  on('job:lines', ({ id, stream, lines, skipped }: { id: number; stream: string; lines: string[]; skipped: number }) =>
    set((s) => ({ jobs: s.jobs.map((j) => {
      if (j.id !== id) return j
      const all = append(j.lines, lines.map((line) => ({ stream, line })))
      return { ...j, lines: all.lines, skipped: (j.skipped ?? 0) + skipped + all.dropped }
    }) })),
  )
  on('job:exit', ({ id, ...rest }) => set((s) => ({
    // A helper that did its work would only push out runs that somebody may look for.
    jobs: s.jobs.filter((j) => j.id !== id || !(isEarly(j) || (rest.code === 0 && isHelper(j)))).map((j) => (j.id === id ? { ...j, ...rest } : j)),
  })))
  // A busy node logs thousands of lines a second, each an event of its own.
  let logged: string[] = []
  on('anvil:log', ({ line }: { line: string }) => {
    if (logged.push(line) > 1) return
    setTimeout(() => {
      const more = logged
      logged = []
      set((s) => ({ nodeLog: append(s.nodeLog, more).lines }))
    }, 60)
  })
  on('anvil:status', (node: NodeStatus) => void onNode(node))
  on('chain:head', (head) => set({ head }))
  on('app:close', () => set({ leaving: { action: 'Quit', go: quit } }))
  useStore.subscribe((s, p) => {
    if (!!s.unsaved.length !== !!p.unsaved.length) guardClose(!!s.unsaved.length)
  })
  await connectEvents()
  await onNode(await call<NodeStatus>('anvil.status'))
  set({ ready: true })
}

async function onNode(node: NodeStatus) {
  const changed = node.url !== get().node.url || node.attached?.id !== get().node.attached?.id || !node.running
  if (get().sendQuestion && get().sendQuestion!.attachment !== node.attached?.id) answerSend(false)
  set(changed ? { node, head: null, accounts: [], labels: {}, selectedTx: null, imported: [] } : { node })
  if (!node.running) return
  try {
    const accounts = await call<Hex[]>('rpc.call', { method: 'eth_accounts' })
    const names = ['Alice', 'Bob', 'Carol', 'Dave', 'Erin', 'Frank', 'Grace', 'Heidi', 'Ivan', 'Judy']
    // The familiar names say "test account", which these may not be.
    const real = node.attached?.test === false
    const labels = Object.fromEntries(accounts.map((a, i) => [a.toLowerCase(), { name: (!real && names[i]) || `Account ${i}` }]))
    const b = await call('rpc.call', { method: 'eth_getBlockByNumber', params: ['latest', false] })
    set((s) => ({ accounts, labels: { ...labels, ...s.labels }, head: { number: b.number, hash: b.hash, timestamp: b.timestamp } }))
  } catch {
    /* remote endpoints may not expose accounts */
  }
}
