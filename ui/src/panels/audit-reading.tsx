import { useMemo, useState } from 'react'
import { Meter } from '../components/charts'
import { Badge, Button, Check, Empty, ErrorBox, Note, Section, Stat, Stats } from '../components/ui'
import { int } from '../lib/format'
import { keyOf, reading, unfound, type Piece } from './audit-changes'
import { open, readState, strayed, unanswered, type Remark } from './audit-model'
import { inline, Place, Text, useVersions } from './audit-parts'
import { confirmRemark, markRead, patchRemark, promote, removeRemark, useAudit } from './audit-state'

export function Reading() {
  const error = useVersions()
  const { audit, texts, surface } = useAudit()
  const { scope, read, remarks } = audit!
  const [left, setLeft] = useState(false)
  const groups = useMemo(() => reading(scope, texts ?? {}), [scope, texts])
  const missing = useMemo(() => (texts ? unfound(scope, texts) : []), [scope, texts])
  const entries = useMemo(() => new Map(surface?.flatMap((c) => c.entries.map((e) => [`${c.name} ${e.file}:${e.line}`, e] as const))), [surface])
  const state = (p: Piece) => readState(read, keyOf(p), p.of)
  const mark = (pieces: Piece[], yes: boolean) => markRead(pieces.map((p) => ({ key: keyOf(p), of: p.of })), yes)
  if (error) return <div className="pad"><ErrorBox error={error} /></div>
  if (!scope.length && !remarks.length) return <Empty icon="search" title="No contract in scope"><p>What you read is counted for the contracts in scope.</p><Button onClick={() => useAudit.setState({ tab: 'scope' })}>Choose contracts</Button></Empty>
  const all = groups.flatMap((g) => g.pieces), done = all.filter((p) => state(p) === 'read').length, changed = all.filter((p) => state(p) === 'changed').length
  const sorted = [...remarks].sort((a, b) => Number(unanswered(b)) - Number(unanswered(a)) || a.file.localeCompare(b.file) || a.line - b.line)
  return (
    <div className="pad">
      <Stats>
        <Stat label="Read" value={`${int(done)} of ${int(all.length)}`} sub="functions, modifiers and declarations" />
        <Stat label="Changed since you read it" value={<b className={changed ? 'bad' : undefined}>{int(changed)}</b>} />
        <Stat label="Open questions" value={int(remarks.filter(unanswered).length)} sub={`${int(remarks.length)} notes and questions`} />
      </Stats>
      {all.length > 0 && <Meter value={done / all.length} tone={done === all.length ? 'good' : undefined} label="Share of the code in scope that has been read" />}
      <p className="muted aud-text">In the editor, <kbd>Alt+R</kbd> marks the function at the cursor as read, <kbd>Alt+N</kbd> writes a note at its line, and <kbd>Alt+Q</kbd> a question. All of them go along with the code when it moves. When a function changes, its mark no longer counts.</p>
      <Section title={`Notes and questions (${remarks.length})`}>
        {sorted.map((r) => <RemarkView key={r.id} r={r} />)}
        {!remarks.length && <p className="muted">None yet.</p>}
      </Section>
      <Section title="What to read" actions={<Check checked={left} onValue={setLeft}>Only what is left</Check>}>
        {missing.length > 0 && <Note tone="warning">Not in the sources of this project, so not counted here: {missing.join(', ')}.</Note>}
        {groups.map((g) => {
          const shown = left ? g.pieces.filter((p) => state(p) !== 'read') : g.pieces, n = g.pieces.filter((p) => state(p) === 'read').length
          return (
            <section key={`${g.file}:${g.name}`} aria-label={g.name || `Functions of ${g.file}`}>
              <div className="aud-group aud-flat"><b>{g.name || 'Functions outside of contracts'}</b><Place file={g.file} line={g.pieces[0].line} /><span className="muted">{n} of {g.pieces.length} read</span><span className="spacer" /><Button small kind="ghost" onClick={() => mark(g.pieces, n < g.pieces.length)}>{n < g.pieces.length ? 'Mark all as read' : 'Mark none as read'}</Button></div>
              {shown.map((p) => {
                const s = state(p), e = entries.get(`${g.name} ${g.file}:${p.line}`), about = remarks.filter((r) => r.file === p.file && r.anchor?.in === p.id).length
                return (
                  <div key={p.id} className="aud-read" data-piece={p.id}>
                    <Check checked={s === 'read'} onValue={(yes) => mark([p], yes)}><span className="mono">{p.kind === 'rest' ? 'What it declares' : p.id.slice(g.name ? g.name.length + 1 : 0)}</span></Check>
                    <Place file={p.file} line={p.line} />
                    {s === 'changed' && <Badge tone="warning">Changed since you read it</Badge>}
                    {e && open(e) && <span className="muted">anyone can change state with it</span>}
                    {about > 0 && <span className="muted">{about} {about === 1 ? 'note' : 'notes'}</span>}
                  </div>
                )
              })}
              {!shown.length && <p className="muted">All of it is read.</p>}
            </section>
          )
        })}
      </Section>
    </div>
  )
}

/** One note or question, here and in the editor. */
export function RemarkView({ r, place = true }: { r: Remark; place?: boolean }) {
  const at = useAudit((s) => s.places[r.id])
  const [removing, setRemoving] = useState(false)
  const question = r.kind === 'question', answered = !!r.answer?.trim(), again = strayed(r, at)
  return (
    <div className="aud-remark" data-remark={r.id}>
      <div className="row">
        <Badge tone={!question ? 'neutral' : answered ? 'good' : 'warning'}>{!question ? 'Note' : answered ? 'Answered' : 'Question'}</Badge>
        {place && <Place file={r.file} line={at?.line ?? r.line} />}
        {r.anchor?.in && <span className="mono muted">{r.anchor.in}</span>}
        <span className="spacer" />
        {removing
          ? <><span>Delete it?</span><Button small kind="danger" onClick={() => removeRemark(r.id)}>Delete</Button><Button small onClick={() => setRemoving(false)}>Keep</Button></>
          : <><Button small kind="ghost" icon="plus" title="Turn it into a finding" onClick={() => promote(r)}>Finding</Button><Button small kind="ghost" onClick={() => setRemoving(true)}>Delete</Button></>}
      </div>
      <Text rows={2} aria-label={`${question ? 'Question' : 'Note'} ${r.id}`} value={r.text} onValue={(text) => patchRemark(r.id, { text })} />
      {question && <Text rows={answered ? 2 : 1} aria-label={`Answer to ${r.id}`} placeholder="The answer, once you know it" value={r.answer ?? ''} onValue={(answer) => patchRemark(r.id, { answer })} />}
      {again && <Note tone="warning"><div className="row"><span>{inline(again)}</span><span className="spacer" />{at?.line && <Button small onClick={() => confirmRemark(r)}>It still holds</Button>}</div></Note>}
    </div>
  )
}
