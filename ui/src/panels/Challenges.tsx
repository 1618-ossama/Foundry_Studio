import { useEffect, useState } from 'react'
import { Code } from '../components/Code'
import { Icon } from '../components/Icon'
import { Markdown } from '../components/Markdown'
import { Badge, Button, Empty, ErrorBox, Modal, Note, Section, Select, Tabs } from '../components/ui'
import { openFile, openPanel, useStore } from '../store'
import { CHECKLIST } from './audit-model'
import { addIssue } from './audit-state'
import { FixResult } from './ChallengeResult'
import { checkExploit, checkFix, isOpen, load, note, openChallenge, progressOf, showSolution, startOver, useChallenges, type Challenge, type Progress, type Solution } from './challenges-state'
import ScriptStages from './ScriptChallenge'
import './Learn.css'
import './Challenges.css'

const LEVELS = { 1: 'First steps', 2: 'Harder', 3: 'Hard' } as const
const state = (p: Progress) => (p.exploit && p.fix ? 'solved' : p.exploit ? 'exploited' : p.fix ? 'fixed' : '')

export default function Challenges() {
  const { all, error, progress, selected } = useChallenges()
  useEffect(() => void load(), [])
  if (error) return <div className="pad"><ErrorBox error={error} /></div>
  if (!all) return <Empty title="Loading challenges…" />
  const current = all.find((c) => c.id === selected) ?? all[0]
  if (!current) return <Empty title="No challenges">This build has none.</Empty>
  const pick = (id: string) => useChallenges.setState({ selected: id })
  const levels = ([1, 2, 3] as const).filter((l) => all.some((c) => c.level === l))
  return (
    <div className="learn-root">
      <nav className="learn-nav" aria-label="Challenges">
        {levels.map((l) => (
          <div key={l}>
            <h3>{LEVELS[l]}</h3>
            {all.filter((c) => c.level === l).map((c) => {
              const s = state(progressOf(progress, c.id))
              return (
                <button key={c.id} type="button" aria-current={c === current} onClick={() => pick(c.id)}>
                  <span>{c.title}{c.kind === 'script' && <> <span className="chl-kind">Bitcoin</span></>}</span><small>{s === 'solved' ? <><Icon name="check" size={11} /> solved</> : s}</small>
                </button>
              )
            })}
          </div>
        ))}
      </nav>
      <div className="learn-main">
        <div className="learn-picker"><Select aria-label="Challenge" value={current.id} onValue={pick} options={all.map((c) => ({ value: c.id, label: `${c.title}${c.kind === 'script' ? ' · Bitcoin' : ''}${state(progressOf(progress, c.id)) ? ` (${state(progressOf(progress, c.id))})` : ''}` }))} /></div>
        <View key={current.id} c={current} p={progressOf(progress, current.id)} />
      </div>
    </div>
  )
}

function View({ c, p }: { c: Challenge; p: Progress }) {
  const root = useStore((s) => s.project?.root)
  const { checking, exploited, fixed, solutions } = useChallenges()
  const [asking, setAsking] = useState<'solution' | 'over' | null>(null)
  const opened = isOpen(root, c.id)
  const topic = CHECKLIST.find((t) => t.id === c.topic)?.title
  const e = exploited[c.id], f = fixed[c.id], solution = solutions[c.id]
  return (
    <div className="stack chl">
      <header className="stack">
        <div className="row"><h2>{c.title}</h2><Badge>{LEVELS[c.level]}</Badge>{c.kind === 'script' && <Badge tone="info">Bitcoin</Badge>}{(p.exploit || p.shown) && topic && <span className="muted">Kind of flaw: {topic}</span>}</div>
        <div className="chl-text"><Markdown text={c.brief} /></div>
        <p className="chl-text"><b>Your goal.</b> {c.goal}</p>
        {c.kind === 'contract' && <div className="row">
          {opened
            ? <><Button icon="edit" onClick={() => openFile('test/Exploit.t.sol')}>Your exploit</Button><Button icon="file" onClick={() => openFile('test/Scenario.sol')}>The scenario</Button><Button icon="shield" onClick={() => openPanel('audit')}>Audit it</Button></>
            : <Button kind="primary" icon="folderOpen" onClick={() => openChallenge(c.id)}>{p.exploit || p.fix || p.hints ? 'Open again' : 'Open the challenge'}</Button>}
          <span className="muted">{opened ? 'It is open as a project: every tool of the app works on it.' : 'Opens as a project of its own. What you write is kept.'}</span>
        </div>}
      </header>

      {c.kind === 'script' ? <ScriptStages c={c} p={p} /> : <>
      <section className="chl-stage" aria-label="Exploit">
        <header><h3>1. Exploit it</h3>{p.exploit && <Badge tone="good">Done</Badge>}<span className="spacer" /><Button small icon="play" disabled={!opened || !!checking} onClick={() => checkExploit(c.id)}>Check my exploit</Button></header>
        <p className="muted chl-text">Write <code>exploit()</code> in <code>test/Exploit.t.sol</code>. It runs against the original contract, whatever you have changed since.</p>
        {checking === 'exploit' && <div className="row muted" role="status"><span className="spinner" />Running your exploit…</div>}
        {e && ('ok' in e ? (e.ok
          ? <Note tone="good"><b>It works.</b> Now fix the contract so that neither this nor anything like it does.</Note>
          : <Note tone="warning"><b>Not yet.</b> {e.reason ?? 'The exploit failed without a reason.'}</Note>) : <ErrorBox error={e.message} detail={e.detail} />)}
        {p.exploit && opened && <div className="row"><Button small icon="plus" onClick={() => record(c)}>Record it as a finding</Button><span className="muted">In the audit of this project, with your exploit as its proof.</span></div>}
      </section>

      <section className="chl-stage" aria-label="Fix">
        <header><h3>2. Fix it</h3>{p.fix && <Badge tone="good">Done</Badge>}<span className="spacer" /><Button small icon="play" disabled={!opened || !!checking} onClick={() => checkFix(c.id)}>Check my fix</Button></header>
        <p className="muted chl-text">Change the contract in <code>src/</code>. It has to keep doing its job, and other exploits of the same flaw are tried on it, too. Keep the names, the constructor and the functions.</p>
        {checking === 'fix' && <div className="row muted" role="status"><span className="spinner" />Testing the contract, then attacking it…</div>}
        {f && ('ok' in f ? <FixResult f={f} what="contract" /> : <ErrorBox error={f.message} detail={f.detail} />)}
      </section>
      </>}

      <Section title="Hints" actions={p.hints < c.hints.length && <Button small onClick={() => note(c.id, { hints: p.hints + 1 })}>{p.hints ? 'One more hint' : 'Give me a hint'}</Button>}>
        {p.hints === 0 ? <p className="muted">There are {c.hints.length}. The last one says almost everything.</p> : <ol className="chl-hints chl-text">{c.hints.slice(0, p.hints).map((h) => <li key={h}><Markdown text={h} /></li>)}</ol>}
      </Section>

      <div className="row">
        {!solution && <Button small kind="ghost" onClick={() => (p.exploit && p.fix ? showSolution(c.id) : setAsking('solution'))}>Show the solution</Button>}
        {(p.exploit || p.fix || p.hints > 0 || opened || p.draft) && <Button small kind="ghost" onClick={() => setAsking('over')}>Start over</Button>}
      </div>
      {solution && <SolutionView s={solution} />}

      {asking === 'solution' && <Ask title="Show the solution?" go="Show it" onClose={() => setAsking(null)} onGo={() => showSolution(c.id)}>It contains a working exploit, the fixed {c.kind === 'script' ? 'script' : 'contract'} and an explanation. You can still solve the challenge afterwards.</Ask>}
      {asking === 'over' && <Ask title="Start over?" go="Delete my changes" onClose={() => setAsking(null)} onGo={() => startOver(c.id)}>{c.kind === 'script' ? 'Your unlocking data and your script are deleted. This cannot be undone.' : 'Your exploit, your changes to the contract and your audit of this challenge are deleted. This cannot be undone.'}</Ask>}
    </div>
  )
}

const Ask = ({ title, go, onGo, onClose, children }: { title: string; go: string; onGo: () => Promise<unknown>; onClose: () => void; children: React.ReactNode }) => (
  <Modal title={title} onClose={onClose} footer={<><Button autoFocus onClick={onClose}>Cancel</Button><Button kind="primary" onClick={async () => { onClose(); await onGo() }}>{go}</Button></>}><p>{children}</p></Modal>
)

function SolutionView({ s }: { s: Solution }) {
  const a = s.attempt
  const exploit = a ? `${a.witness}\n\n# lock time ${a.locktime}, sequence ${a.sequence}` : s.exploit!
  const files = [{ path: 'Exploit', text: exploit }, ...s.sources]
  const [shown, setShown] = useState(files[0].path)
  const text = files.find((f) => f.path === shown)!.text
  return (
    <Section title="Solution">
      <div className="chl-text"><Markdown text={s.explanation} /></div>
      <Tabs value={shown} onValue={setShown} tabs={files.map((f) => ({ id: f.path, label: f.path === 'Exploit' ? 'An exploit' : `Fixed: ${f.path.split('/').pop()}` }))} />
      {a ? <pre className="chl-script">{text.trimEnd()}</pre> : <div className="chl-code"><Code source={text} /></div>}
    </Section>
  )
}

const record = (c: Challenge) => addIssue({
  title: '', impact: 'high', likelihood: 'high', origin: `challenge: ${c.id}`,
  proof: { path: 'test/Exploit.t.sol', contract: 'Exploit', test: 'test_exploit', shows: 'passes' },
})
