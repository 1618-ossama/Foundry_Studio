import { useMemo, useState } from 'react'
import { isTauri, pickDirectory } from '../backend'
import { useWidth } from '../components/charts'
import { highlight } from '../components/Code'
import { Badge, Button, Check, cx, Empty, ErrorBox, Field, Input, Note, Section, Split, Tabs, Toolbar, type Tone } from '../components/ui'
import { dateTime, int } from '../lib/format'
import { diffLines, folded } from '../lib/diff'
import { openPanel, useStore } from '../store'
import { about, callers, KEPT, keyOf, named, type Change, type Fate, type Since } from './audit-changes'
import { mismatch, readState } from './audit-model'
import { inline, Place, useShort, useSince, useVersions } from './audit-parts'
import { forgetKept, keepFolder, keepThis, markRead, runProofs, useAudit } from './audit-state'
import { useTests } from './tests-state'

const FATE: Record<Fate, { word: string; tone: Tone }> = { changed: { word: 'Changed', tone: 'serious' }, new: { word: 'New', tone: 'warning' }, gone: { word: 'Gone', tone: 'neutral' }, moved: { word: 'Moved', tone: 'neutral' }, same: { word: 'The same', tone: 'neutral' } }

export function Changes() {
  const error = useVersions()
  const { audit, texts, kept, keptError } = useAudit()
  const [tab, setTab] = useState<'code' | 'outside' | 'proofs'>('code')
  const [other, setOther] = useState(false)
  const since = useSince()
  if (error) return <div className="pad"><ErrorBox error={error} /></div>
  if (!texts || kept === undefined || (kept && !since)) return <Empty title="Loading…" />
  if (!kept) return (
    <div className="pad">
      {keptError && <ErrorBox error={keptError} />}
      <h2>What has changed since an earlier version</h2>
      <p className="muted aud-text">Keep the code as it is when you begin or hand over a review. After that, this lists function by function what has changed, and runs the proof of every finding against the fixes. The copy is kept in <code>{KEPT}</code>, so it needs no Git.</p>
      <Choose />
    </div>
  )
  const { changes, storage, callable } = since!
  const different = changes.filter((c) => c.fate !== 'same').length, proofs = audit!.issues.filter((i) => i.proof && i.status !== 'rejected').length
  return (
    <div className="fill">
      <Toolbar>
        <span>Compared with <b>{kept.label || 'an unnamed version'}</b>, <span className="muted">kept {dateTime(kept.at)}</span></span>
        <span className="spacer" />
        <Button small kind="ghost" aria-expanded={other} onClick={() => setOther(!other)}>Another version…</Button>
      </Toolbar>
      {other && <div className="pad aud-other"><Note>The version that is kept now is replaced.</Note><Choose done={() => setOther(false)} /></div>}
      <Tabs value={tab} onValue={setTab} tabs={[{ id: 'code', label: 'Code', count: different }, { id: 'outside', label: 'Storage and interface', count: storage.length + callable.length }, { id: 'proofs', label: 'Proofs', count: proofs }]} />
      <div className="grow">
        {tab === 'code' ? <Code changes={changes} /> : tab === 'outside' ? <Outside known={Object.keys(kept.contracts).length > 0} storage={storage} callable={callable} /> : <Proofs />}
      </div>
    </div>
  )
}

function Choose({ done }: { done?: () => void }) {
  const commit = useAudit((s) => s.audit!.commit), kept = useAudit((s) => s.kept)
  const building = useStore((s) => s.building)
  const [label, setLabel] = useState<string>()
  const [from, setFrom] = useState('')
  const name = label ?? commit.slice(0, 12)
  return (
    <>
      <div className="row end"><div className="aud-wide"><Field label="Name of this version"><Input value={name} maxLength={200} onValue={setLabel} placeholder="Before the fixes" /></Field></div><Button kind={kept ? undefined : 'primary'} icon="save" disabled={building} onClick={async () => { await keepThis(name.trim()); done?.() }}>Keep the code as it is now</Button></div>
      <div className="row end"><div className="aud-wide"><Field label="Or the folder of an earlier version, with its src or contracts folder in it"><Input mono value={from} onValue={setFrom} placeholder="/home/you/projects/vault-before" /></Field></div>
        {isTauri && <Button onClick={async () => { const d = await pickDirectory('Folder of an earlier version', from); if (d) setFrom(d) }}>Browse</Button>}
        <Button icon="folder" disabled={!from.trim().startsWith('/')} onClick={async () => { await keepFolder(from.trim()); done?.() }}>Take it from there</Button></div>
      {kept && <div className="row"><Button small kind="ghost" onClick={async () => { await forgetKept(); done?.() }}>Keep no version</Button></div>}
    </>
  )
}

const keyed = (c: Change) => `${c.fate} ${keyOf(c.now ?? c.was!)}`

function Code({ changes }: { changes: Change[] }) {
  const { issues, read } = useAudit((s) => s.audit!)
  const [ref, width] = useWidth()
  const short = useShort()
  const [picked, setPicked] = useState<string>()
  const shown = changes.filter((c) => c.fate !== 'same'), same = changes.length - shown.length
  const current = shown.find((c) => keyed(c) === picked) ?? shown[0]
  const narrow = width < 760
  const groups = (['changed', 'new', 'gone', 'moved'] as const).map((fate) => ({ fate, list: shown.filter((c) => c.fate === fate) })).filter((g) => g.list.length)
  return (
    <div className="fill" ref={ref}>
      {!current ? <Empty icon="check" title="Nothing has changed"><p>All {int(same)} functions, modifiers and declarations are as they were. Comments do not count.</p></Empty> : (
        <Split key={String(narrow)} vertical={narrow} size={narrow ? 36 : 36}>
          <div>
            {groups.map((g) => (
              <section key={g.fate} aria-label={FATE[g.fate].word}>
                <div className="aud-group"><b>{FATE[g.fate].word}</b><span className="muted">{g.list.length}</span></div>
                {g.list.map((c) => {
                  const p = c.now ?? c.was!, found = about(c, issues), unread = c.now && readState(read, keyOf(c.now), c.now.of) !== 'read'
                  return (
                    <button key={keyed(c)} type="button" className={cx('aud-item', c === current && 'on')} aria-pressed={c === current} onClick={() => setPicked(keyed(c))}>
                      <span className={cx('aud-dot', c.now && !unread && 'on')} title={!c.now ? undefined : unread ? 'Not read as it is now' : 'Read'} /><span className="mono">{p.id || 'Imports'}</span><span className="muted mono">{short(p.file)}:{p.line}</span>
                      {found.length > 0 && <span className="full muted">{found.map((i) => i.id).join(', ')}</span>}
                    </button>
                  )
                })}
              </section>
            ))}
            <p className="pad muted">{int(same)} more are the same. Comments do not count.</p>
          </div>
          <Detail key={keyed(current)} c={current} />
        </Split>
      )}
    </div>
  )
}

function Detail({ c }: { c: Change }) {
  const { issues, read } = useAudit((s) => s.audit!)
  const surface = useAudit((s) => s.surface)
  const { was, now } = c, p = now ?? was!
  const found = about(c, issues), from = now && p.kind !== 'rest' ? callers(now, surface) : []
  const elsewhere = was && now && (was.file !== now.file || was.id !== now.id)
  const state = now && readState(read, keyOf(now), now.of)
  return (
    <div className="pad">
      <div className="aud-head"><h2 className="mono">{named(p)}</h2><Badge tone={FATE[c.fate].tone}>{FATE[c.fate].word}</Badge>{now && <Place file={now.file} line={now.line} />}</div>
      {elsewhere && <p className="muted">It was <code>{named(was)}</code> in <code>{was.file}</code>.</p>}
      {!now && <p className="muted">It was in <code>{p.file}</code>, line {p.line}.</p>}
      {from.length > 0 && <p className="aud-text">Runs in <span className="mono">{from.slice(0, 20).join(', ')}</span>{from.length > 20 && ` and ${from.length - 20} more`}.</p>}
      <p className="aud-text">{found.length ? <>Findings about it: {found.map((i, n) => <span key={i.id}>{n > 0 && ', '}<button type="button" className="aud-link" onClick={() => useAudit.setState({ tab: 'findings', selected: i.id })}>{i.id} {inline(i.title)}</button></span>)}.</> : <span className="muted">No finding is about it.</span>}</p>
      {now && state && (
        <div className="row">
          <Check checked={state === 'read'} onValue={(yes) => markRead([{ key: keyOf(now), of: now.of }], yes)}>I have read it as it is now</Check>
          <span className="spacer" />
          <Button small icon="beaker" title="See whether the tests notice small changes to what is new here" onClick={() => { useTests.setState({ view: 'mutation', toMutate: now.file }); openPanel('tests') }}>Test its tests</Button>
        </div>
      )}
      {c.fate !== 'moved' && <Diff before={was?.text} after={now?.text} numbers={p.kind === 'rest' ? undefined : { was: was?.line ?? 1, now: now?.line ?? 1 }} />}
    </div>
  )
}

/** `numbers` are those of the first lines. */
function Diff({ before, after, numbers }: { before?: string; after?: string; numbers?: { was: number; now: number } }) {
  const [whole, setWhole] = useState(false)
  const all = useMemo(() => (before === undefined ? [] : after === undefined ? [] : diffLines(before, after)), [before, after])
  const one = before === undefined ? { sign: '+' as const, text: after! } : after === undefined ? { sign: '-' as const, text: before } : undefined
  const lines = one ? one.text.split('\n').map((text, k) => ({ sign: one.sign, text, line: k + 1 })) : whole ? all : folded(all)
  const KIND = { '+': 'new', '-': 'old', ' ': undefined }, WORD = { '+': 'Added', '-': 'Removed', ' ': undefined }
  return (
    <div className="aud-diff" role="group" aria-label="What changed">
      {lines.map((l, k) => typeof l === 'number'
        ? <button key={k} type="button" className="aud-more" onClick={() => setWhole(true)}>{l} lines without a change</button>
        : <div key={k} className={cx('aud-line', numbers && 'numbered', KIND[l.sign])} title={WORD[l.sign]}><span aria-hidden>{l.sign === '-' ? '−' : l.sign}</span>{numbers && <i>{(l.sign === '-' ? numbers.was : numbers.now) + l.line - 1}</i>}<code>{highlight(l.text)}</code></div>)}
    </div>
  )
}

function Outside({ known, storage, callable }: { known: boolean; storage: Since['storage']; callable: Since['callable'] }) {
  if (!known) return <Empty icon="layers" title="Not known for that version"><p>Its sources came from a folder, or were not built. Storage layout and interface come from the compiler.</p></Empty>
  const contracts = [...new Set(callable.map((c) => c.contract))]
  return (
    <div className="pad">
      <Section title="Storage layout">
        <p className="muted aud-text">A proxy keeps its storage when its code is replaced. What has moved there or has another type is then read as something else.</p>
        {storage.map((s, n) => <div key={n} className="row"><Badge tone={s.danger ? 'critical' : 'neutral'}>{s.danger ? 'Breaks an upgrade' : 'Harmless'}</Badge><span className="mono">{s.contract}</span><span>{inline(s.what)}</span></div>)}
        {!storage.length && <p>No contract has another storage layout.</p>}
      </Section>
      <Section title="What can be called">
        <p className="muted aud-text">Functions, events and errors of the contracts. Whoever calls a function that is gone gets a revert, or the fallback.</p>
        {contracts.map((name) => (
          <div key={name}><b className="mono">{name}</b>{callable.filter((c) => c.contract === name).map((c) => <div key={c.line + c.fate} className={cx('aud-line', c.fate === 'new' ? 'new' : 'old')} title={c.fate === 'new' ? 'New' : 'Gone'}><span aria-hidden>{c.fate === 'new' ? '+' : '−'}</span><code>{c.line}</code></div>)}</div>
        ))}
        {!callable.length && <p>Nothing was added or taken away.</p>}
      </Section>
      <p className="muted aud-text">Both are those of the last build, for contracts that are in both versions under the same name and file.</p>
    </div>
  )
}

const shows = (r?: { reproduced: boolean | null }) => (!r ? <span className="muted">Not run</span> : r.reproduced === null ? <Badge tone="warning">No result</Badge> : r.reproduced ? <Badge tone="critical">Flaw reproduced</Badge> : <Badge tone="good">No longer reproduced</Badge>)

function Proofs() {
  const audit = useAudit((s) => s.audit!), proving = useAudit((s) => s.proving), sources = useAudit((s) => s.sources)
  const [error, setError] = useState<{ message: string; detail?: string }>()
  const all = audit.issues.filter((i) => i.proof && i.status !== 'rejected'), without = audit.issues.filter((i) => !i.proof && i.status !== 'rejected')
  const run = async () => {
    setError(undefined)
    try {
      await runProofs()
    } catch (e) {
      setError({ message: (e as Error).message, detail: (e as { detail?: string }).detail })
    }
  }
  if (!all.length) return <Empty icon="beaker" title="No finding has a proof"><p>A proof is a test that shows the flaw. Under Findings, each finding can have one.</p></Empty>
  return (
    <div className="pad">
      <div className="row"><Button kind="primary" icon="play" disabled={proving} onClick={run}>Run all proofs</Button>{proving ? <span className="row muted" role="status"><span className="spinner" />Running {all.length} {all.length === 1 ? 'proof' : 'proofs'} against the code as it is now…</span> : <span className="muted">Runs the test of each finding against the code as it is now.</span>}</div>
      {error && <ErrorBox error={error.message} detail={error.detail} />}
      <div className="aud-scroll">
        <table className="table aud-table">
          <thead><tr><th>Finding</th><th>Before</th><th>Now</th><th>What to know</th></tr></thead>
          <tbody>{all.map((i) => {
            const { last, before } = i.proof!, wrong = mismatch(i, sources)
            return (
              <tr key={i.id} data-proof={i.id}>
                <td><button type="button" className="aud-link" onClick={() => useAudit.setState({ tab: 'findings', selected: i.id })}>{i.id} {i.title ? inline(i.title) : 'Untitled'}</button></td>
                <td>{before ? <>{shows(before)} <span className="muted">{dateTime(before.at)}</span></> : <span className="muted">—</span>}</td>
                <td>{shows(last)} {last && <span className="muted">{dateTime(last.at)}</span>}</td>
                <td>{wrong && <div>{inline(wrong)}</div>}{last?.reason && <div className="muted">{last.reason}</div>}</td>
              </tr>
            )
          })}</tbody>
        </table>
      </div>
      {without.length > 0 && <p className="muted">Without a proof: {without.map((i) => i.id).join(', ')}.</p>}
    </div>
  )
}
