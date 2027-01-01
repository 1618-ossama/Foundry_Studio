// The six workspaces, each a dock with its own layout, and the panels in them.
import { createDockview, type AddPanelOptions, type DockviewApi, type DockviewGroupPanel } from 'dockview-react'
import { Component, lazy, memo, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { call } from './backend'
import type { IconName } from './components/Icon'
import { Button, cx, Empty, ErrorBox, focusAfterDialog } from './components/ui'
import { get, HOME, lookAgain, set, useStore, type Workspace } from './store'

/** `needs`: the least width it is of use in. Where it would get less beside another panel, or leave it less, a panel opens as a tab. */
type PanelDef = { title: string; load: () => Promise<{ default: ComponentType }>; needs?: number }
export const PANELS: Record<string, PanelDef> = {
  home: { title: 'Dashboard', load: () => import('./panels/Home') },
  explorer: { title: 'Explorer', load: () => import('./panels/Explorer') },
  editor: { title: 'Editor', load: () => import('./panels/Editor') },
  problems: { title: 'Problems & output', load: () => import('./panels/Problems') },
  terminal: { title: 'Terminal', load: () => import('./panels/Terminal') },
  chisel: { title: 'Chisel REPL', load: () => import('./panels/Chisel') },
  docs: { title: 'Docs', load: () => import('./panels/Docs') },
  settings: { title: 'Settings', load: () => import('./panels/Settings') },
  interact: { title: 'Contracts', load: () => import('./panels/Interact') },
  cast: { title: 'Cast', load: () => import('./panels/Cast') },
  architecture: { title: 'Architecture', load: () => import('./panels/Architecture') },
  chain: { title: 'Blocks', load: () => import('./panels/Chain') },
  transaction: { title: 'Transaction', load: () => import('./panels/Transaction') },
  // 80 characters of a line.
  debugger: { title: 'EVM debugger', load: () => import('./panels/Debugger'), needs: 700 },
  compare: { title: 'Compare', load: () => import('./panels/Compare') },
  notebook: { title: 'Notebook', load: () => import('./panels/Notebook') },
  storage: { title: 'Storage', load: () => import('./panels/Storage') },
  opcodes: { title: 'Bytecode', load: () => import('./panels/Opcodes') },
  node: { title: 'Node', load: () => import('./panels/Node') },
  defi: { title: 'DeFi lab', load: () => import('./panels/Defi') },
  tests: { title: 'Tests', load: () => import('./panels/Tests') },
  gas: { title: 'Gas', load: () => import('./panels/Gas') },
  coverage: { title: 'Coverage', load: () => import('./panels/Coverage') },
  security: { title: 'Security', load: () => import('./panels/Security') },
  audit: { title: 'Audit', load: () => import('./panels/Audit') },
  learn: { title: 'Experiments', load: () => import('./panels/Learn') },
  challenges: { title: 'Challenges', load: () => import('./panels/Challenges') },
  consensus: { title: 'Consensus model', load: () => import('./panels/Consensus') },
  networks: { title: 'Networks', load: () => import('./panels/Networks') },
  bitcoin: { title: 'Bitcoin chain', load: () => import('./panels/Bitcoin') },
  'btc-build': { title: 'Build a transaction', load: () => import('./panels/BtcBuild') },
  'btc-script': { title: 'Script', load: () => import('./panels/BtcScript') },
  'btc-locks': { title: 'Locks', load: () => import('./panels/BtcLocks') },
  plugins: { title: 'Plugin views', load: () => import('./panels/PluginViews') },
}

/** `at` and `size`: the side of the first group it is on, and how much it gets there in a dock of the usual size. */
interface Group { ids: string[]; at?: 'left' | 'right' | 'above' | 'below'; size?: number }
export const LAYOUTS: Record<Workspace, { label: string; icon: IconName; hint: string; groups: Group[] }> = {
  develop: {
    label: 'Develop', icon: 'code', hint: 'Write, compile, deploy, interact',
    groups: [
      { ids: ['home', 'editor', 'architecture'] },
      { ids: ['explorer'], at: 'left', size: 250 },
      { ids: ['interact', 'cast', 'docs'], at: 'right', size: 380 },
      { ids: ['problems', 'terminal', 'chisel'], at: 'below', size: 230 },
    ],
  },
  observe: {
    label: 'Observe', icon: 'eye', hint: 'Blocks, transactions, opcodes, storage',
    groups: [{ ids: ['transaction', 'debugger', 'compare', 'storage', 'opcodes', 'notebook'] }, { ids: ['chain'], at: 'above', size: 250 }],
  },
  simulate: {
    label: 'Simulate', icon: 'flask', hint: 'Anvil control and DeFi models',
    groups: [{ ids: ['defi', 'networks'] }, { ids: ['node'], at: 'left', size: 400 }],
  },
  test: {
    label: 'Test', icon: 'beaker', hint: 'Fuzzing, invariants, coverage, gas, security, audits',
    groups: [{ ids: ['tests', 'gas', 'coverage', 'security', 'audit'] }],
  },
  bitcoin: {
    label: 'Bitcoin', icon: 'coin', hint: 'A private Bitcoin chain: coins, transactions, blocks, scripts',
    groups: [{ ids: ['bitcoin'] }, { ids: ['btc-build', 'btc-script', 'btc-locks'], at: 'right', size: 560 }],
  },
  learn: {
    label: 'Learn', icon: 'book', hint: 'Experiments on a live EVM, and audit challenges',
    groups: [{ ids: ['learn', 'challenges', 'consensus'] }],
  },
}
export const ORDER = Object.keys(LAYOUTS) as Workspace[]
const usualGroup = (ws: Workspace, id: string) => LAYOUTS[ws].groups.find((g) => g.ids.includes(id))

// ---- the panels ----

class Boundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError = (error: Error) => ({ error })
  render() {
    if (!this.state.error) return this.props.children
    return <div className="pad"><ErrorBox error={`This panel crashed: ${this.state.error.message}`} detail={this.state.error.stack} /><Button icon="refresh" onClick={() => this.setState({ error: undefined })}>Reload panel</Button></div>
  }
}
const scrolled = new Map<HTMLElement, ScrollToOptions>()
/** Notes how far something is scrolled. What is at its end stays there: a log may grow while nobody looks. */
function remember(event: Event) {
  const e = event.target as HTMLElement
  const kept = (at: number, seen: number, all: number) => (at && all - at - seen < 24 ? 1e7 : at)
  scrolled.set(e, { left: kept(e.scrollLeft, e.clientWidth, e.scrollWidth), top: kept(e.scrollTop, e.clientHeight, e.scrollHeight) })
}
/** The browser forgets it for whatever moves in the page, and a dock moves things when a group comes, goes or shows another tab. */
function scrollBack() {
  for (const [e, at] of scrolled) {
    if (!Object.values(hosts).some((h) => h.contains(e))) scrolled.delete(e)
    else if (e.isConnected && !e.scrollTop && !e.scrollLeft) e.scrollTo({ ...at, behavior: 'instant' })
  }
}

/**
 * Each panel is drawn once, into an element of its own, which is what the docks pass on. So a panel that moves to
 * another dock is still the same one: its shell runs on, and its form keeps what was typed.
 */
const hosts = Object.fromEntries(Object.keys(PANELS).map((id) => {
  const e = document.createElement('div')
  e.className = 'panel'
  e.dataset.panel = id
  e.tabIndex = -1
  e.addEventListener('scroll', remember, true)
  return [id, e]
}))
const contents = Object.fromEntries(Object.entries(PANELS).map(([id, p]) => [id, lazy(p.load)]))
const Live = memo(({ id }: { id: string }) => {
  const C = contents[id]
  return createPortal(<Boundary><Suspense fallback={<Empty title="Loading…" />}><C /></Suspense></Boundary>, hosts[id])
})

/** The panels that run, and the docks that have none. A tab nobody opened should not cost a shell or a REPL, so a panel starts when it is first shown. */
const useDocks = create<{ running: string[]; empty: Workspace[] }>(() => ({ running: [], empty: [] }))
const apis = {} as Record<Workspace, DockviewApi>
const dockOf = (id: string) => ORDER.find((ws) => apis[ws]?.getPanel(id))

/** Starts what is seen for the first time, and ends what was closed. A panel on its way to another dock is in neither, so this has to run after the move. */
function settle() {
  ORDER.forEach(fillers)
  const seen = apis[get().workspace].panels.filter((p) => p.api.isVisible).map((p) => p.id)
  if (seen.join() !== get().shown.join()) set({ shown: seen })
  useDocks.setState((s) => ({
    running: [...new Set([...s.running, ...seen])].filter(dockOf),
    empty: ORDER.filter((ws) => !apis[ws].panels.length),
  }))
  scrollBack()
}

// ---- where they are ----

const NARROW = 1100
/**
 * Where a panel goes that is not in this workspace yet. In its own workspace it goes back to its usual neighbours, or to
 * its usual side. In another one it is a guest, and opens beside the panel you came from: in a group that has only guests,
 * if there is another one, else in half of the space, if both halves can still be used and have the width that is needed
 * there. If not, it becomes a tab in the largest group; in a narrow window, in the group where you are.
 */
function put(ws: Workspace, id: string, inactive = false) {
  const api = apis[ws]
  // The sizes below are those beside each other.
  api.exitMaximizedGroup()
  const add = (position?: AddPanelOptions['position'], size?: Pick<AddPanelOptions, 'initialWidth' | 'initialHeight'>, hidden = inactive) =>
    api.addPanel({ id, component: id, title: PANELS[id].title, position, inactive: hidden, ...size } as AddPanelOptions)
  const from = api.activeGroup ?? api.groups[0]
  if (!from) return add()
  const usual = usualGroup(ws, id)
  const neighbour = api.panels.find((p) => usual?.ids.includes(p.id))
  if (neighbour) return add({ referencePanel: neighbour })
  const middle = api.panels.find((p) => LAYOUTS[ws].groups[0].ids.includes(p.id))
  // Settings and plugin views are at home here, and in no layout.
  if (HOME[id] === ws && !usual && middle) return add({ referencePanel: middle })
  if (usual?.at) {
    // In a small window, or with large text, the middle would have no room left.
    const share = (all: number, usually: number) => Math.round(Math.min(usual.size!, usual.size! * 1.25 * (all / usually)))
    const size = usual.at === 'left' || usual.at === 'right' ? { initialWidth: share(api.width, 1412) } : { initialHeight: share(api.height, 856) }
    return add(middle ? { referencePanel: middle, direction: usual.at } : { direction: usual.at }, size)
  }
  if (innerWidth < NARROW) return add({ referenceGroup: from })
  const needed = (id: string) => PANELS[id].needs ?? 380, needs = needed(id)
  const guests = api.groups.find((g) => g !== from && g.width >= needs && !g.panels.some((p) => usualGroup(ws, p.id)))
  if (guests) return add({ referenceGroup: guests })
  const { width, height } = from
  const wide = width >= height
  if (wide ? width >= 2 * Math.max(needs, ...from.panels.map((p) => needed(p.id))) && height >= 300 : height >= 600 && width >= Math.max(500, needs)) {
    // Only a panel that is moved takes its half from this one group. One that is added takes it from all in the row.
    const panel = add({ referenceGroup: from }, undefined, true)
    panel.api.moveTo({ group: from, position: wide ? 'right' : 'bottom', skipSetActive: inactive })
    return panel
  }
  // Where it is wide enough, if anywhere, and then where the most room is.
  const fits = (g: DockviewGroupPanel) => Math.min(g.width / needs, 1)
  return add({ referenceGroup: api.groups.reduce((a, b) => ((fits(b) - fits(a) || b.width * b.height - a.width * a.height) > 0 ? b : a)) })
}
function take(id: string) {
  const api = apis[dockOf(id)!]
  api?.removePanel(api.getPanel(id)!)
}
/** Lays a dock out as it comes, without the panels that are elsewhere. */
function build(ws: Workspace) {
  for (const id of LAYOUTS[ws].groups.flatMap((g) => g.ids)) if (!dockOf(id)) put(ws, id, true)
  apis[ws].panels[0]?.api.setActive()
}
/** Brings the panels of a workspace home from wherever they are, and sends its guests home. */
export function resetLayout(ws: Workspace) {
  const guests = apis[ws].panels.map((p) => p.id).filter((id) => !usualGroup(ws, id))
  for (const id of [...guests, ...LAYOUTS[ws].groups.flatMap((g) => g.ids)]) take(id)
  for (const id of guests) if (usualGroup(HOME[id], id)) put(HOME[id], id, true)
  build(ws)
  set({ workspace: ws })
}

function open(id: string) {
  const { workspace } = get()
  if (dockOf(id) !== workspace) {
    take(id)
    put(workspace, id)
  }
  apis[workspace].getPanel(id)!.api.setActive()
  enter(hosts[id])
}

// ---- one panel in all of the workspace ----

const inGrid = (g: DockviewGroupPanel) => g.api.location.type === 'grid'
/** What `fill` would do: nothing for a group that floats, or that has no other beside it. */
export const filling = (ws = get().workspace, group = apis[ws]?.activeGroup) =>
  (apis[ws]?.hasMaximizedGroup() ? 'back' : group && inGrid(group) && apis[ws].groups.filter(inGrid).length > 1 ? 'fill' : undefined)
/** Gives one group all of the workspace, or the others their room back. Another panel that is opened or chosen does that, too. */
export function fill(ws = get().workspace, group = apis[ws]?.activeGroup) {
  const api = apis[ws], what = filling(ws, group)
  if (what === 'back') api.exitMaximizedGroup()
  else if (what) group?.api.maximize()
  if (what && api.activePanel) enter(hosts[api.activePanel.id])
}
/** The button for it in the header of each group. Two presses on a tab do the same. */
function fillers(ws: Workspace) {
  for (const group of apis[ws].groups) {
    const button = group.element.querySelector<HTMLButtonElement>('.dock-fill'), what = filling(ws, group)
    if (!button) continue
    button.hidden = !what || !inGrid(group)
    button.title = `${what === 'back' ? 'Show the other panels again' : 'Fill the workspace'} (Ctrl+Shift+M)`
    button.ariaLabel = what === 'back' ? 'Show the other panels again' : `Fill the workspace with ${group.activePanel?.title}`
    button.ariaPressed = String(what === 'back')
  }
}

// ---- the keyboard ----

/** What takes the keyboard in a panel, the rail or the top bar. In other panels it is the panel itself, and Tab goes on from there. */
const TAKES = '.xterm-helper-textarea, .monaco-editor .inputarea, .monaco-editor .native-edit-context, .dbg[tabindex], .rail [aria-current=true], .topbar button:enabled'
function enter(region: HTMLElement) {
  const panel = region.querySelector<HTMLElement>('.panel') ?? region
  if (panel.contains(document.activeElement)) return
  const own = [...panel.querySelectorAll<HTMLElement>(TAKES)].find((e) => e.getClientRects().length)
  focusAfterDialog(own ?? panel)
}
/** Takes the keyboard round the panels on screen, the rail and the top bar. */
export function nextRegion(step: 1 | -1) {
  const groups = [...document.querySelectorAll<HTMLElement>('.dock.on .dv-groupview')].filter((g) => g.offsetWidth && g.offsetHeight)
  const regions = [...groups, ...document.querySelectorAll<HTMLElement>('.rail, .topbar')]
  const at = regions.findIndex((r) => r.contains(document.activeElement))
  enter(regions.at((at + step) % regions.length)!)
}

// ---- saving and loading ----

const VERSION = 2
/** `known` are the panels there were when it was saved. Layouts from before that was noted knew all but the newest two. */
interface Saved { version: number; layout: Parameters<DockviewApi['fromJSON']>[0]; known?: string[]; at?: number }

const changed = new Set<Workspace>()
let saving: ReturnType<typeof setTimeout>
/** Together, because a panel that moves changes two of them. */
function save(ws: Workspace) {
  changed.add(ws)
  clearTimeout(saving)
  saving = setTimeout(() => {
    for (const w of changed) {
      const layout: Saved['layout'] & { grid: { maximizedNode?: unknown } } = apis[w].toJSON()
      // The app starts with all of them.
      delete layout.grid.maximizedNode
      void call('store.set', { key: `layout-${w}`, value: { version: VERSION, layout, known: Object.keys(PANELS), at: Date.now() } }).catch(() => {})
    }
    changed.clear()
  }, 800)
}
function makeDock(ws: Workspace, element: HTMLElement, saved?: Saved) {
  const elsewhere = (id: string) => ORDER.some((w) => w !== ws && apis[w]?.getPanel(id))
  const api = apis[ws] = createDockview(element, {
    className: 'dockview-theme-dark studio-dock',
    createComponent: ({ name }) => ({ element: elsewhere(name) ? document.createElement('div') : hosts[name], init: () => {} }),
    createRightHeaderActionComponent: (group) => {
      const element = document.createElement('button')
      element.type = 'button'
      element.className = 'dock-fill'
      element.onclick = () => fill(ws, group)
      return { element, init: () => {}, dispose: () => {} }
    },
  })
  element.addEventListener('dblclick', (e) => {
    const on = e.target as HTMLElement
    if (on.closest('.dv-tab') && !on.closest('.dv-default-tab-action')) fill(ws)
  })
  api.layout(element.clientWidth, element.clientHeight)
  try {
    if (!saved) throw 0
    api.fromJSON(saved.layout)
    for (const p of [...api.panels]) if (elsewhere(p.id)) api.removePanel(p)
    const known = saved.known ?? Object.keys(PANELS).filter((id) => id !== 'audit' && id !== 'challenges')
    for (const id of Object.keys(PANELS)) if (HOME[id] === ws && !known.includes(id) && !dockOf(id)) put(ws, id, true)
  } catch {
    api.clear()
    build(ws)
  }
}
async function makeDocks(grids: Record<Workspace, HTMLElement>) {
  const all = await Promise.all(ORDER.map(async (ws) => {
    const saved: Saved | null = await call('store.get', { key: `layout-${ws}` }).catch(() => null)
    return { ws, saved: saved?.version === VERSION ? saved : undefined }
  }))
  // A panel that two layouts claim stays where it was saved last: the app can end between the two saves of a move.
  const age = (s?: Saved) => (s ? -(s.at ?? 0) : 1)
  for (const { ws, saved } of all.sort((a, b) => age(a.saved) - age(b.saved))) makeDock(ws, grids[ws], saved)
  for (const ws of ORDER) {
    apis[ws].onDidLayoutChange(() => { settle(); save(ws) })
    apis[ws].onDidActivePanelChange(lookAgain)
  }
}

export const Docks = memo(() => {
  const ready = useStore((s) => s.ready)
  const workspace = useStore((s) => s.workspace)
  const asked = useStore((s) => s.focusPanel)
  const { running, empty } = useDocks()
  const [made, setMade] = useState(false)
  const grids = useRef({} as Record<Workspace, HTMLElement>)

  useEffect(() => { if (ready) void makeDocks(grids.current).then(() => setMade(true)) }, [ready])
  useEffect(() => {
    lookAgain()
    if (!made) return
    if (!apis[workspace].panels.length) build(workspace)
    settle()
  }, [made, workspace])
  useEffect(() => { if (made && asked) open(asked.id) }, [made, asked])

  return (
    <>
      {ORDER.map((ws) => (
        <div key={ws} className={cx('dock', ws === workspace && 'on')}>
          <div ref={(e) => { if (e) grids.current[ws] = e }} />
          {empty.includes(ws) && <Empty title="No panel is open here"><p>They are closed, or open in another workspace.</p><Button onClick={() => resetLayout(ws)}>Bring them back</Button></Empty>}
        </div>
      ))}
      {running.map((id) => <Live key={id} id={id} />)}
    </>
  )
})
