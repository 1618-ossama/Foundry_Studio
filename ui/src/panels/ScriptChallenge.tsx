// The two stages of a challenge about a Bitcoin script. There is no project: what the player writes
// is here, kept with the progress, and judged by the app's own script interpreter.
import { Button, ErrorBox, Field, Input, KV, Note, Badge } from '../components/ui'
import { checkExploit, checkFix, DEFAULTS, draft, stepThrough, useChallenges, type Progress, type ScriptChallenge } from './challenges-state'
import { FixResult } from './ChallengeResult'

export default function Stages({ c, p }: { c: ScriptChallenge; p: Progress }) {
  const { checking, exploited, fixed } = useChallenges()
  const d = { ...DEFAULTS, ...p.draft }, script = d.script ?? c.script
  const e = exploited[c.id], f = fixed[c.id]
  const secrets = Object.entries(c.secrets ?? {})
  const { height, age, value } = c.situation
  return (
    <>
      <section className="chl-stage" aria-label="The coin">
        <header><h3>The coin</h3></header>
        <pre className="chl-script" aria-label="Locking script">{c.script.trimEnd()}</pre>
        <KV rows={[
          ['Amount', `${value.toLocaleString('en-US')} sat`],
          ['The chain is at block', height.toLocaleString('en-US')],
          ['The coin is', `${age.toLocaleString('en-US')} blocks old`],
          ...Object.entries(c.keys).map(([name, who]) => [<code key={name}>{`<pub:${name}>`}</code>, who] as [React.ReactNode, React.ReactNode]),
          ...secrets.map(([name, s]) => [<code key={name}>{`<${name}>`}</code>, `${s.known ? 'You know it' : 'You do not know it'}: ${s.note} (${s.length} bytes)`] as [React.ReactNode, React.ReactNode]),
        ]} />
        <p className="muted chl-text">The coin is locked to the hash of this script (P2WSH). The names in angle brackets stand for test keys and data of this story. No real key is used.</p>
      </section>

      <section className="chl-stage" aria-label="Exploit">
        <header><h3>1. Spend it</h3>{p.exploit && <Badge tone="good">Done</Badge>}</header>
        <Field label="Unlocking data" hint="One item after the other; the last one ends on top of the stack. Numbers, 'text', <hexadecimal>, <> for nothing, and the names above. <sig:you> is your signature of this transaction.">
          <textarea className="input mono" rows={2} spellCheck={false} value={d.witness} onChange={(x) => draft(c.id, { witness: x.target.value })} />
        </Field>
        <div className="chl-fields">
          <Field label="Lock time" hint="Of your transaction. 0 means none."><Input mono inputMode="numeric" value={d.locktime} onValue={(v) => draft(c.id, { locktime: digits(v) })} /></Field>
          <Field label="Sequence" hint="Of your input. 4294967293 switches relative locks off."><Input mono inputMode="numeric" value={d.sequence} onValue={(v) => draft(c.id, { sequence: digits(v) })} /></Field>
        </div>
        <div className="row">
          <Button small kind="primary" icon="play" disabled={!!checking} onClick={() => checkExploit(c.id)}>Check my exploit</Button>
          <Button small icon="stepOver" onClick={() => stepThrough(c.id, false)}>Step through it</Button>
        </div>
        {e && ('ok' in e ? (e.ok
          ? <Note tone="good"><b>It works.</b> {e.policy ? `A miner could put this in a block, although nodes would not pass it on: ${e.policy}. ` : ''}Now fix the script so that neither this nor anything like it does.</Note>
          : <Note tone="warning"><b>Not yet.</b> {e.reason}</Note>) : <ErrorBox error={e.message} detail={e.detail} />)}
      </section>

      <section className="chl-stage" aria-label="Fix">
        <header><h3>2. Fix it</h3>{p.fix && <Badge tone="good">Done</Badge>}</header>
        <Field label="Fixed locking script" hint="Everybody with a right to the coin must still be able to spend it, with the same data as before or with a signature of theirs added. # starts a comment.">
          <textarea className="input mono" rows={Math.min(18, script.split('\n').length + 1)} spellCheck={false} value={script} onChange={(x) => draft(c.id, { script: x.target.value })} />
        </Field>
        <div className="row">
          <Button small kind="primary" icon="play" disabled={!!checking} onClick={() => checkFix(c.id)}>Check my fix</Button>
          <Button small icon="stepOver" onClick={() => stepThrough(c.id, true)}>Step through it</Button>
          <span className="muted">Stepping through runs your unlocking data against this script.</span>
        </div>
        {f && ('ok' in f ? <FixResult f={f} what="script" /> : <ErrorBox error={f.message} detail={f.detail} />)}
      </section>
    </>
  )
}

const digits = (v: string) => v.replace(/\D/g, '').slice(0, 10)
