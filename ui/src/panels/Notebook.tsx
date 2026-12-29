import { useEffect, useState } from 'react'
import { toHex, type Hex } from 'viem'
import { call } from '../backend'
import { Markdown } from '../components/Markdown'
import { Badge, Button, Empty, ErrorBox, Field, Input, Section, Spacer, Tabs, Toolbar } from '../components/ui'
import { getBlock, getTx, rpc } from '../lib/chain'
import { decodeCall } from '../lib/abi'
import { errText, int, short } from '../lib/format'
import { debug, openTx, useStore } from '../store'
import type { RpcTx } from '../types'
import { useContracts } from './dbg-names'
import { ExportDialog, ImportDialog } from './notebook-files'
import { move } from './notebook-model'
import { EMPTY, useNotebook } from './notebook-state'
import './Notebook.css'

/** Enough to pick from; older ones are found by hash in Blocks. */
const SHOWN = 100

/** The newest transactions mined on this node (not those of a forked chain), and the listed ones. */
function useTransactions(forkBlock: number | null) {
  const head = useStore((s) => s.head?.hash)
  const url = useStore((s) => s.node.url)
  const hashes = useNotebook((s) => s.items.map((i) => i.hash).join())
  const [state, setState] = useState<{ url?: string | null; recent: RpcTx[]; listed: Record<string, RpcTx | null>; error?: string }>({ recent: [], listed: {} })

  useEffect(() => {
    if (!url) return
    let live = true
    const load = async () => {
      const info = await rpc<{ forkConfig: { forkBlockNumber: Hex | number | null } }>('anvil_nodeInfo').catch(() => undefined)
      const floor = Number(info?.forkConfig.forkBlockNumber ?? forkBlock ?? -1)
      const recent: RpcTx[] = []
      for (let n = Number(await rpc<Hex>('eth_blockNumber')); live && n > floor && n >= 0 && recent.length < SHOWN; n -= 20) {
        const numbers = Array.from({ length: Math.min(20, n - Math.max(floor, -1)) }, (_, i) => n - i)
        const blocks = await Promise.all(numbers.map((b) => getBlock(toHex(b))))
        recent.push(...blocks.flatMap((b) => [...(b?.transactions ?? [])].reverse()))
      }
      const listed = await Promise.all((hashes ? (hashes.split(',') as Hex[]) : []).map(async (h) => [h, await getTx(h)] as const))
      if (live) setState({ url, recent: recent.slice(0, SHOWN), listed: Object.fromEntries(listed) })
    }
    load().catch((e) => live && setState({ url, recent: [], listed: {}, error: errText(e) }))
    return () => void (live = false)
  }, [head, url, hashes, forkBlock])

  return state.url === url ? state : { recent: [], listed: {} as Record<string, RpcTx | null>, error: undefined }
}

export default function Notebook() {
  const { title, notes, items, forkBlock, reading } = useNotebook()
  const running = useStore((s) => s.node.running)
  const { recent, listed, error } = useTransactions(forkBlock)
  const all = [...recent, ...Object.values(listed).filter((t): t is RpcTx => !!t)]
  const { contract, name } = useContracts(all.flatMap((t) => [t.from, t.to]))
  const [dialog, setDialog] = useState<'export' | 'import' | 'clear'>()
  const picked = new Set(items.map((i) => i.hash))
  const addable = recent.filter((t) => !picked.has(t.hash))

  const what = (t: RpcTx) => {
    const c = contract(t.to)
    const fn = t.to ? (c && decodeCall(t.input, [c])?.name) ?? (t.input === '0x' ? 'transfer' : t.input.slice(0, 10)) : 'deploy'
    return <span className="nb-what">{name(t.from)} → {t.to ? <>{name(t.to)} <code>{fn}</code></> : 'new contract'} <span className="muted">block {int(t.blockNumber ?? 0)}</span></span>
  }
  const add = (hashes: Hex[]) => useNotebook.setState({ items: [...items, ...hashes.map((hash) => ({ hash, note: '' }))] })
  const note = (i: number, text: string) => useNotebook.setState({ items: items.map((x, n) => (n === i ? { ...x, note: text } : x)) })

  return (
    <div className="fill nb">
      <Toolbar>
        <Tabs value={reading ? 'read' : 'write'} onValue={(v) => useNotebook.setState({ reading: v === 'read' })} tabs={[{ id: 'write', label: 'Write' }, { id: 'read', label: 'Read' }]} />
        <Spacer />
        <Button small onClick={() => setDialog('import')}>Import…</Button>
        <Button small kind="primary" disabled={!running} title={running ? undefined : 'Start a node first: the file holds its chain'} onClick={() => setDialog('export')}>Export…</Button>
      </Toolbar>
      <div className="grow">
        <div className="pad">
          {!running && !notes && !items.length && (
            <Empty title="No experiment yet">
              <span>Pick transactions from a local chain, order them, add notes, and hand the whole thing to someone as one file. Or open a file you were given.</span>
              <div className="row">
                <Button icon="play" onClick={() => call('anvil.start', {})}>Start Anvil</Button>
                <Button onClick={() => setDialog('import')}>Import experiment…</Button>
              </div>
            </Empty>
          )}
          {(running || notes || items.length > 0) && (
            <>
              {reading ? (
                <article className="stack">
                  <h2>{title || 'Untitled experiment'}</h2>
                  {notes.trim() ? <Markdown text={notes} /> : <p className="muted">No notes.</p>}
                </article>
              ) : (
                <div className="stack">
                  <Field label="Title"><Input value={title} onValue={(v) => useNotebook.setState({ title: v })} maxLength={100} placeholder="What this shows" /></Field>
                  <Field label="Notes (Markdown)"><textarea className="input mono" rows={6} value={notes} maxLength={100_000} placeholder="What to look for, and why it happens" onChange={(e) => useNotebook.setState({ notes: e.target.value })} /></Field>
                </div>
              )}
              {!running && <p className="muted">No node is running, so the transactions cannot be shown or replayed. Import the experiment again, or start the node they were made on.</p>}
              {error && <ErrorBox error={`Cannot read the chain: ${error}`} detail="Check that the node is still running." />}
              <Section title={`Transactions (${items.length})`}>
                {!items.length && <p className="muted">None picked. Add them below in the order a reader should follow.</p>}
                <ol className="nb-items">
                  {items.map((item, i) => {
                    const tx = listed[item.hash]
                    return (
                      <li key={item.hash} data-testid="item">
                        <div className="nb-head">
                          <b>{i + 1}</b>
                          {tx ? what(tx) : <span className="nb-what"><code>{short(item.hash, 6)}</code> {running && tx === null && <Badge tone="warning">Not on this chain</Badge>}</span>}
                          <span className="nb-actions">
                            <Button small disabled={!tx} onClick={() => openTx(item.hash)}>Inspect</Button>
                            <Button small disabled={!tx} onClick={() => debug({ kind: 'tx', hash: item.hash })}>Debug</Button>
                            {!reading && (
                              <>
                                <Button small kind="ghost" disabled={i === 0} aria-label={`Move transaction ${i + 1} up`} onClick={() => useNotebook.setState({ items: move(items, i, -1) })}>↑</Button>
                                <Button small kind="ghost" disabled={i === items.length - 1} aria-label={`Move transaction ${i + 1} down`} onClick={() => useNotebook.setState({ items: move(items, i, 1) })}>↓</Button>
                                <Button small kind="ghost" icon="cross" aria-label={`Remove transaction ${i + 1}`} onClick={() => useNotebook.setState({ items: items.filter((_, n) => n !== i) })} />
                              </>
                            )}
                          </span>
                        </div>
                        {reading ? item.note.trim() && <Markdown text={item.note} />
                          : <textarea className="input" rows={2} value={item.note} maxLength={20_000} aria-label={`Note on transaction ${i + 1}`} placeholder="Note (Markdown)" onChange={(e) => note(i, e.target.value)} />}
                      </li>
                    )
                  })}
                </ol>
              </Section>
              {!reading && running && (
                <Section title="On this chain" actions={<Button small disabled={!addable.length} onClick={() => add([...addable].reverse().map((t) => t.hash))}>Add all</Button>}>
                  {!recent.length ? <p className="muted">No transactions yet. Deploy or call a contract, then pick it here.</p>
                    : !addable.length ? <p className="muted">All of them are listed above.</p> : (
                      <ul className="nb-chain">
                        {addable.map((t) => <li key={t.hash}>{what(t)}<Button small aria-label={`Add ${short(t.hash)}`} onClick={() => add([t.hash])}>Add</Button></li>)}
                      </ul>
                    )}
                </Section>
              )}
              {!reading && (title || notes || items.length > 0) && (
                <div className="row">
                  {dialog === 'clear'
                    ? <><Button small kind="danger" onClick={() => { useNotebook.setState(EMPTY); setDialog(undefined) }}>Clear notes and list</Button><Button small onClick={() => setDialog(undefined)}>Keep</Button></>
                    : <Button small kind="ghost" onClick={() => setDialog('clear')}>Clear notebook…</Button>}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {dialog === 'export' && <ExportDialog onClose={() => setDialog(undefined)} />}
      {dialog === 'import' && <ImportDialog onClose={() => setDialog(undefined)} />}
    </div>
  )
}
