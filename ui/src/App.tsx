import { useEffect, useRef, useState } from 'react'
import { call } from './backend'
import { ConfirmAttached } from './components/ConfirmAttached'
import { TrustQuestion } from './components/Trust'
import { Icon } from './components/Icon'
import { Outcomes, Toasts } from './components/Toasts'
import { Button, cx, dialogOpen, Modal, Spacer, useDialog } from './components/ui'
import GoToFile from './components/GoToFile'
import { Docks, fill, filling, LAYOUTS, nextRegion, ORDER, PANELS, resetLayout } from './docks'
import { chainName } from './lib/chain-names'
import { int } from './lib/format'
import { sizeKeys } from './lib/size'
import { useEditor } from './panels/editor-state'
import { build, closeProject, editorHooks, guard, lookAgain, openPanel, openProblems, openProject, reviewTrust, set, toast, useBuild, useStore } from './store'

/** As the Tests panel's button does it, but whatever its filters say. */
async function runAllTests() {
  const t = await import('./panels/tests-state')
  openPanel('tests')
  t.resetFor(useStore.getState().project?.root ?? null)
  const state = t.useTests.getState()
  if (t.isBusy(state)) return toast('note', 'No test was run: other tests are running.')
  const wrong = t.FIELDS.find((f) => f.key !== 'matchPath' && t.fieldError(f.key, state.form[f.key]))
  if (wrong) throw new Error(`No test was run: “${wrong.label}” under Conditions is not valid.`)
  t.useTests.setState({ view: 'results' })
  await t.run('all tests', { matchTest: undefined, matchContract: undefined, matchPath: undefined })
}

function CommandPalette({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const [recent, setRecent] = useState<string[]>([])
  const project = useStore((s) => s.project)
  const node = useStore((s) => s.node)
  const file = useEditor((s) => s.active)
  const list = useRef<HTMLUListElement>(null)
  const { ref, leave } = useDialog(onClose)
  useEffect(() => void call<string[] | null>('store.get', { key: 'recent' }).then((r) => setRecent(r ?? []), () => {}), [])
  const items = [
    ...Object.entries(PANELS).map(([id, p]) => ({ label: `Open ${p.title}`, run: () => openPanel(id) })),
    ...(project ? [
      { label: 'Build project', run: () => void build() },
      { label: 'Force rebuild', run: () => void build(true) },
      { label: 'Run all tests', run: () => void guard(runAllTests) },
      ...(file?.endsWith('.sol') ? [{ label: `Format ${file}`, run: () => { openPanel('editor'); void guard(() => editorHooks.format(file)) } }] : []),
      { label: 'Close project', run: () => void guard(closeProject) },
    ] : []),
    node.running
      ? { label: node.managed ? 'Stop node' : 'Detach from node', run: () => void guard(() => call('anvil.stop')) }
      : { label: 'Start Anvil node', run: () => void guard(() => call('anvil.start', {})) },
    ...recent.filter((r) => r !== project?.root).map((r) => ({ label: `Open recent project ${r.split('/').pop()} (${r})`, run: () => void guard(() => openProject(r)) })),
    ...(filling() ? [{ label: filling() === 'back' ? 'Show the other panels again' : 'Fill the workspace with this panel', run: () => fill() }] : []),
    ...ORDER.map((w) => ({ label: `Reset ${LAYOUTS[w].label} layout`, run: () => resetLayout(w) })),
  ].filter((i) => q.toLowerCase().split(' ').every((w) => i.label.toLowerCase().includes(w)))
  // The focus goes back first, so that what the command opens has the last word.
  const run = (i?: { run: () => void }) => { leave(); onClose(); i?.run() }
  const move = (step: number) => {
    const to = (at + step + items.length) % Math.max(1, items.length)
    setAt(to)
    list.current?.children[to]?.scrollIntoView({ block: 'nearest' })
  }
  return (
    <div className="modal-back top" onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); onClose() } }}>
      <div className="palette" ref={ref} role="dialog" aria-modal="true" aria-label="Command palette">
        <input autoFocus className="input" placeholder="Type a command or panel name" value={q} onChange={(e) => { setQ(e.target.value); setAt(0); list.current?.scrollTo(0, 0) }}
          role="combobox" aria-label="Command or panel" aria-expanded aria-autocomplete="list" aria-controls="palette-list" aria-activedescendant={items[at] && `palette-${at}`}
          onKeyDown={(e) => {
            // Without this, Enter would also press whatever gets the focus back.
            if (e.key === 'Enter') { e.preventDefault(); run(items[at]) }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1) }
          }} />
        {/* Not `mouseenter`: a list that scrolls under a resting pointer would take the selection along. */}
        <ul id="palette-list" role="listbox" aria-label="Commands" ref={list}>{items.map((i, n) => <li key={i.label} id={`palette-${n}`} role="option" aria-selected={n === at} className={cx(n === at && 'on')} onMouseMove={() => setAt(n)} onClick={() => run(i)}>{i.label}</li>)}</ul>
        {!items.length && <p className="muted pad" role="status">No matches</p>}
      </div>
    </div>
  )
}

/** Shown when something would drop unsaved edits: closing the project, or the window. */
function Unsaved() {
  const leaving = useStore((s) => s.leaving)
  const unsaved = useStore((s) => s.unsaved)
  if (!leaving) return null
  const stay = () => set({ leaving: null })
  const go = async () => { set({ leaving: null, unsaved: [] }); await leaving.go() }
  return (
    <Modal title="Unsaved changes" onClose={stay} footer={
      <>
        <Button onClick={stay}>Cancel</Button>
        <Button kind="danger" onClick={go}>Discard</Button>
        <Button kind="primary" autoFocus onClick={async () => { await editorHooks.saveAll(); await go() }}>Save all</Button>
      </>
    }>
      <p>{leaving.action} without saving {unsaved.length === 1 ? 'this file' : `these ${unsaved.length} files`}?</p>
      <ul className="mono">{unsaved.map((f) => <li key={f}>{f}</li>)}</ul>
    </Modal>
  )
}

function BuildStatus() {
  const project = useStore((s) => s.project)
  const built = useBuild()
  const icon = ({ ok: 'check', errors: 'cross', failed: 'cross', never: 'layers', building: 'layers' } as const)[built.state]
  if (!project) return <button type="button" onClick={() => openProblems()}>Problems</button>
  return <button type="button" className="build-status" title={`${built.text}\nOpen Problems`} onClick={() => openProblems()}><Icon name={icon} size={12} />{built.short}</button>
}

export function App() {
  const s = useStore()
  const [palette, setPalette] = useState(false)
  useEffect(sizeKeys, [])
  useEffect(() => {
    window.addEventListener('focus', lookAgain)
    return () => window.removeEventListener('focus', lookAgain)
  }, [])
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'F6' && !dialogOpen()) { e.preventDefault(); nextRegion(e.shiftKey ? -1 : 1) }
      if (!(e.ctrlKey || e.metaKey)) return
      // Ctrl+K and Ctrl+B are line-editing keys in a shell; workspace switching still works there.
      if (!e.shiftKey && 'kb'.includes(e.key) && (e.target as Element).closest?.('.xterm')) return
      if (e.key === 'k' || (e.shiftKey && e.key.toLowerCase() === 'p')) { e.preventDefault(); setPalette(true) }
      if (e.key === 'b' && useStore.getState().project) { e.preventDefault(); void build() }
      if (e.shiftKey && e.key.toLowerCase() === 'm' && !dialogOpen()) { e.preventDefault(); e.stopPropagation(); fill() }
      if (e.key >= '1' && e.key <= '6') { e.preventDefault(); set({ workspace: ORDER[Number(e.key) - 1] }) }
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [])

  const attached = s.node.attached
  const running = s.jobs.filter((j) => j.code === undefined)
  return (
    <div className="app">
      <nav className="rail" aria-label="Workspaces">
        {ORDER.map((w, i) => (
          <button key={w} type="button" className={cx(s.workspace === w && 'on')} aria-current={s.workspace === w} title={`${LAYOUTS[w].hint} (Ctrl+${i + 1})`} onClick={() => set({ workspace: w })}>
            <Icon name={LAYOUTS[w].icon} size={20} /><span>{LAYOUTS[w].label}</span>
          </button>
        ))}
        <Spacer />
        <button type="button" title="Settings" onClick={() => openPanel('settings')}><Icon name="gear" size={20} /><span>Settings</span></button>
      </nav>
      <header className="topbar">
        <strong className="project-name">{s.project?.name ?? 'No project open'}</strong>
        {s.project && s.trust && !s.trust.trusted && <button type="button" className="badge warning trust-badge" title="Nothing of this project is run. Press to decide." onClick={() => void reviewTrust()}><Icon name="shield" size={12} />Not trusted</button>}
        {s.project && <Button small icon="layers" disabled={s.building} onClick={() => void build()}>{s.building ? 'Building…' : 'Build'}</Button>}
        <Spacer />
        <button type="button" className="search" onClick={() => setPalette(true)}><Icon name="search" size={14} />Commands and panels<kbd>Ctrl K</kbd></button>
        <Spacer />
        {s.node.running ? (
          <>
            <button type="button" className="node-pill" onClick={() => openPanel('node')} title={attached ? `${attached.host} · chain id ${attached.chainId ?? 'unknown'}` : s.node.url ?? ''}>
              <i className="dot on" />
              {!attached ? 'Anvil' : attached.test ? 'Attached, test node' : <span className="badge warning"><Icon name="warning" size={12} />Attached · {chainName(attached.chainId)}</span>}
              <b>#{s.head ? int(s.head.number) : '…'}</b>
            </button>
            <Button small icon="stop" onClick={() => call('anvil.stop')}>{s.node.managed ? 'Stop' : 'Detach'}</Button>
          </>
        ) : (
          <><span className="node-pill"><i className="dot" />No node</span><Button small kind="primary" icon="play" onClick={() => call('anvil.start', {})}>Start Anvil</Button></>
        )}
      </header>
      <main className="stage"><Docks /></main>
      <footer className="statusbar">
        <BuildStatus />
        {running.map((j) => <span key={j.id} className="job"><span className="spinner" />{j.tool} {j.args.find((a) => !a.includes('='))} <button type="button" onClick={() => void guard(() => call('job.cancel', { id: j.id }))}>Cancel</button></span>)}
        <Spacer />
        <span title={s.project?.root}>{s.project?.root}</span>
        {/* An address of somebody else's node often holds a key. */}
        <span>{attached ? attached.host : s.node.url}</span>
      </footer>
      <Toasts />
      <Outcomes />
      <TrustQuestion /><ConfirmAttached /><Unsaved />
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
      <GoToFile />
    </div>
  )
}
