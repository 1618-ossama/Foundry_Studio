import { useEffect, useState } from 'react'
import { call, isTauri, pickDirectory, pickFile } from '../backend'
import { Markdown } from '../components/Markdown'
import { Button, Check, ErrorBox, Field, Input, KV, Modal, Note } from '../components/ui'
import { dateTime, errText, int } from '../lib/format'
import { get, toast, useStore } from '../store'
import { fileName, size, SUFFIX, toFile } from './notebook-model'
import { involved, loadExperiment, useNotebook, type Summary } from './notebook-state'

const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/'))

export function ExportDialog({ onClose }: { onClose: () => void }) {
  const project = useStore((s) => s.project)
  const nb = useNotebook()
  const [path, setPath] = useState(() => (project ? `${parentOf(project.root)}/${fileName(nb.title || project.name)}` : ''))
  const [sources, setSources] = useState(true)
  const [history, setHistory] = useState(false)
  const [done, setDone] = useState<{ path: string; bytes: number; contracts: number; sources: number; warnings: string[] }>()
  const [error, setError] = useState<string>()

  const write = async () => {
    setError(undefined)
    try {
      const contracts = (await involved(nb.items)).map((c) => toFile(c, get().builds))
      setDone(await call('experiment.export', {
        path: path.trim(), title: nb.title.trim(), notes: nb.notes, transactions: nb.items, contracts,
        labels: Object.entries(get().labels).map(([address, l]) => ({ address, ...l })),
        includeSources: sources, allHistory: history, forkBlock: nb.forkBlock,
      }))
    } catch (e) {
      setError(errText(e))
    }
  }

  return (
    <Modal title="Export experiment" onClose={onClose} footer={done ? <Button kind="primary" onClick={onClose}>Done</Button> : (
      <>
        <Button onClick={onClose}>Cancel</Button>
        <Button kind="primary" disabled={!path.trim()} onClick={write}>Export</Button>
      </>
    )}>
      {done ? (
        <div className="stack" data-testid="exported">
          <p>Saved {size(done.bytes)} to <span className="mono nb-path">{done.path}</span></p>
          <p className="muted">{done.contracts} contract{done.contracts === 1 ? '' : 's'} and {done.sources} source file{done.sources === 1 ? '' : 's'} included.</p>
          {done.warnings.map((w) => <Note key={w} tone="warning">{w}</Note>)}
        </div>
      ) : (
        <>
          <p className="muted">One file with the chain state, node settings, address labels, contracts, these {nb.items.length} transaction{nb.items.length === 1 ? '' : 's'} and your notes. Private keys, the mnemonic, RPC URLs and paths on this machine are left out. Anyone with the file can read everything on the chain.</p>
          <div className="row end">
            <Field label="Save as" hint={`Full path of a new file ending in ${SUFFIX}`}><Input mono value={path} onValue={setPath} placeholder={`/home/you/${fileName(nb.title)}`} /></Field>
            {isTauri && <Button onClick={async () => { const dir = await pickDirectory('Folder for the experiment'); if (dir) setPath(`${dir}/${fileName(nb.title)}`) }}>Browse…</Button>}
          </div>
          <Check checked={sources} onValue={setSources}>Include source code of the contracts involved</Check>
          <Check checked={history} onValue={setHistory}>Keep history for every block, so unlisted transactions can be debugged too (much larger file)</Check>
          {error && <ErrorBox error={error} />}
        </>
      )}
    </Modal>
  )
}

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const node = useStore((s) => s.node)
  const dirty = useNotebook((s) => !!(s.notes.trim() || s.items.length))
  const [path, setPath] = useState('')
  const [read, setRead] = useState<{ path: string; summary: Summary }>()
  const [forkUrl, setForkUrl] = useState('')
  const [error, setError] = useState<{ text: string; detail?: string }>()
  const [anvil, setAnvil] = useState<string>()
  const s = read?.summary

  useEffect(() => {
    let live = true
    call<{ tools: { name: string; version: string | null }[] }>('toolchain.status').then((t) => live && setAnvil(t.tools.find((x) => x.name === 'anvil')?.version ?? undefined), () => {})
    return () => void (live = false)
  }, [])

  const attempt = async (f: () => Promise<void>) => {
    setError(undefined)
    try {
      await f()
    } catch (e) {
      setError({ text: errText(e), detail: (e as { detail?: string }).detail })
    }
  }
  const look = () => attempt(async () => {
    setRead(undefined)
    setRead({ path: path.trim(), summary: await call<Summary>('experiment.inspect', { path: path.trim() }) })
  })
  const load = () => attempt(async () => {
    await loadExperiment(read!.path, s!.stamp, forkUrl.trim())
    toast('info', `Loaded “${s!.title || 'experiment'}” into a new node`)
    onClose()
  })
  const browse = async () => {
    const file = await pickFile('Open an experiment', path, 'Experiment', 'gz')
    if (file) setPath(file)
  }
  // "1.10.1-stable" and "anvil/v1.10.1" name the same release.
  const release = (v: string) => v.match(/\d+\.\d+\.\d+/)?.[0]

  return (
    <Modal title="Import experiment" onClose={onClose} footer={
      <>
        <Button onClick={onClose}>Cancel</Button>
        {s && <Button kind="primary" onClick={load}>{node.running ? 'Replace node and load' : 'Start node and load'}</Button>}
      </>
    }>
      <form className="row end" onSubmit={(e) => { e.preventDefault(); if (path.trim()) void look() }}>
        <Field label="Experiment file"><Input mono autoFocus value={path} onValue={(v) => { setPath(v); setRead(undefined) }} placeholder={`/path/to/name${SUFFIX}`} /></Field>
        {isTauri && <Button onClick={browse}>Browse…</Button>}
        <Button type="submit" disabled={!path.trim()} onClick={look}>Read file</Button>
      </form>
      {error && <ErrorBox error={error.text} detail={error.detail} />}
      {s && (
        <div className="stack" data-testid="summary">
          <p className="muted">Nothing has been loaded yet. This file comes from someone else: check that it is what you expect.</p>
          <KV rows={[
            ['Title', s.title || '—'],
            ['Exported', dateTime(s.createdAt)],
            ['Size', size(s.bytes)],
            ['Chain', `ID ${s.chainId}, block ${int(s.head.number)}${s.hardfork ? `, ${s.hardfork}` : ''}`],
            ['Transactions', `${s.transactions.length} listed; ${s.history === 'all' ? 'every one on the chain' : 'only listed ones'} can be debugged`],
            ['Contracts', s.contracts.join(', ') || 'none'],
            ['Source files', s.sources.length ? <details><summary>{s.sources.length}</summary><ul className="mono nb-files">{s.sources.map((f) => <li key={f}>{f}</li>)}</ul></details> : 'none'],
            ['Address labels', s.labels],
          ]} />
          {s.notes.trim() && <div className="nb-preview"><Markdown text={s.notes} /></div>}
          {anvil && release(anvil) !== release(s.anvil) && <Note tone="warning">Exported from {s.anvil}; you have Anvil {anvil}. If loading fails, install that version.</Note>}
          {s.fork && (
            <>
              <Note tone="warning">Recorded on a fork at block {int(s.fork.block)}. The listed transactions replay without it. Other state of the forked chain reads as empty, so new calls to its contracts need an RPC endpoint for that chain.</Note>
              <Field label="RPC URL of the forked chain (optional)" hint="Your own endpoint; the file holds none."><Input mono value={forkUrl} onValue={setForkUrl} placeholder="https://…" /></Field>
            </>
          )}
          {node.running && <Note tone="warning">{node.managed ? 'The running node is stopped and its chain is lost. Save a scenario or export first if you need it.' : 'Studio detaches from the attached node and starts its own. The other node is left as it is.'}</Note>}
          {dirty && <Note tone="warning">Your current notebook is replaced by the one in this file.</Note>}
          <p className="muted">Your open project is not changed.</p>
        </div>
      )}
    </Modal>
  )
}
