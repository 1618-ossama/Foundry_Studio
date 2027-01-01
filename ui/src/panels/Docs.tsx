import { useEffect, useMemo, useRef, useState } from 'react'
import { call } from '../backend'
import { Markdown } from '../components/Markdown'
import { Badge, Check, cx, Empty, Input, Select } from '../components/ui'
import { BY_NAME, opcodesOf } from '../lib/opcodes'
import { CHOICES, today, upgrade, UPGRADES } from '../lib/upgrades'
import { PANELS } from '../docks'
import { useStore } from '../store'
import { anchor, TOPICS } from './docs-topics'
import './Docs.css'

/** What the table says holds since Osaka. Older rules had other prices. */
const RULES = CHOICES.slice(0, CHOICES.findIndex((c) => c.value === 'osaka') + 1)
const hex = (n: number) => n.toString(16).padStart(2, '0')

function OpcodeTable() {
  const [q, setQ] = useState('')
  const [rules, setRules] = useState(today().id)
  const needle = q.trim().toLowerCase(), u = upgrade(rules)!, older = opcodesOf(UPGRADES[UPGRADES.indexOf(u) - 1])
  const rows = opcodesOf(u).filter((o) => !needle || o.name.toLowerCase().includes(needle) || o.doc.toLowerCase().includes(needle) || `0x${hex(o.code)}`.startsWith(needle))
  return (
    <div className="docs-ops">
      <div className="row">
        <Input aria-label="Filter opcodes" placeholder="Filter by name, byte (0x54) or description" value={q} onValue={setQ} />
        <Select aria-label="Rules" value={rules} onValue={setRules} options={RULES} />
      </div>
      {!rows.length ? <p className="muted">No opcode matches “{q}”.</p> : (
        <table className="table">
          <thead><tr><th>Byte</th><th>Name</th><th>Stack in → out</th><th className="num">Gas</th><th>Effect</th></tr></thead>
          <tbody>
            {rows.map((o) => (
              <tr key={o.code}>
                <td className="mono">{hex(o.code)}</td>
                <td className="mono">{o.name}{u.opcodes && !older.some((x) => x.code === o.code) && <> <Badge tone="info">new</Badge></>}</td>
                <td className="mono">{o.inputs.join(' ') || '·'} → {o.outputs.join(' ') || '·'}</td>
                <td className="num">{o.gas}</td>
                <td>{o.doc}{o.more && <small className="muted docs-more">Costs {o.more}</small>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

export default function Docs() {
  const focused = useStore((s) => s.focusPanel?.id)
  const page = focused && focused !== 'docs' && PANELS[focused] ? anchor(PANELS[focused].title) : undefined
  const focusAt = useStore((s) => s.focusPanel?.at)
  const [topic, setTopic] = useState(TOPICS[0].id)
  const [q, setQ] = useState('')
  const [follow, setFollow] = useState(true)
  const body = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    void call('store.get', { key: 'settings' }).then((s) => { if (live && s?.docsFollow === false) setFollow(false) }).catch(() => {})
    return () => { live = false }
  }, [])
  useEffect(() => {
    if (follow && TOPICS.some((t) => t.id === page)) setTopic(page!)
  }, [page, focusAt, follow])
  useEffect(() => void body.current?.scrollTo(0, 0), [topic])

  const toggleFollow = async (v: boolean) => {
    setFollow(v)
    const s = await call('store.get', { key: 'settings' })
    await call('store.set', { key: 'settings', value: { ...s, docsFollow: v } })
  }
  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    return TOPICS.filter((t) => {
      const text = `${t.title} ${t.body} ${t.id === 'opcode-reference' ? [...BY_NAME.keys()].join(' ') : ''}`.toLowerCase()
      return words.every((w) => text.includes(w))
    })
  }, [q])
  // A search shows its best match unless the current topic is already one of the results.
  const shown = !q.trim() ? TOPICS.find((t) => t.id === topic) : (found.find((t) => t.id === topic) ?? found[0])
  const groups = [...new Set(found.map((t) => t.group))]
  /** To another page, or to a heading of this one. */
  const follows = (id: string) => {
    if (TOPICS.some((t) => t.id === id)) return setQ(''), setTopic(id)
    const heading = [...body.current!.querySelectorAll('h1, h2, h3, h4')].find((h) => anchor(h.textContent) === id)
    heading?.scrollIntoView({ block: 'start' })
  }

  return (
    <div className="fill docs">
      <div className="toolbar">
        <div className="docs-search"><Input type="search" aria-label="Search documentation" placeholder="Search documentation" value={q} onValue={setQ} /></div>
        <Check checked={follow} onValue={(v) => void toggleFollow(v)}>Follow panel</Check>
      </div>
      <div className="docs-main">
        <nav className="docs-nav" aria-label="Topics">
          {groups.map((g) => (
            <section key={g}>
              <h3>{g}</h3>
              {found.filter((t) => t.group === g).map((t) => (
                <button key={t.id} type="button" className={cx(t.id === shown?.id && 'on')} aria-current={t.id === shown?.id} onClick={() => setTopic(t.id)}>{t.title}</button>
              ))}
            </section>
          ))}
          {!found.length && <p className="muted">No matches</p>}
        </nav>
        <div className="docs-pick">{shown && <Select aria-label="Topic" value={shown.id} onValue={setTopic} options={found.map((t) => ({ value: t.id, label: `${t.group}: ${t.title}` }))} />}</div>
        <div className="docs-body" ref={body} tabIndex={0}>
          {!shown ? <Empty icon="search" title="No topic matches">Try fewer or different words.</Empty> : (
            <>
              <h2>{shown.title}</h2>
              <Markdown text={shown.body} onLink={follows} />
              {shown.id === 'opcode-reference' && <OpcodeTable />}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
