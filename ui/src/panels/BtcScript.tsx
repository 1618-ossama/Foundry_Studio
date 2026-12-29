import { useEffect } from 'react'
import { Badge, Button, cx, ErrorBox, Field, Note, Section, Toolbar } from '../components/ui'
import { change, EXAMPLES, flatten, PHASES, run, show, useScript } from './btc-script'
import './Bitcoin.css'

/** A stack item as people would read it: small numbers and texts as such, the rest shortened. */
export function readable(hex: string): string {
  if (!hex) return '0 (empty)'
  const b = hex.match(/../g)!.map((x) => parseInt(x, 16))
  if (b.length <= 4) {
    const top = b.at(-1)!, n = b.reduce((s, x, i) => s + (i === b.length - 1 ? x & 0x7f : x) * 256 ** i, 0)
    return String(top & 0x80 ? -n : n)
  }
  if (b.every((x) => x >= 32 && x < 127)) return `“${String.fromCharCode(...b)}”`
  return hex.length > 26 ? `${hex.slice(0, 14)}…${hex.slice(-8)}` : hex
}

export default function BtcScript() {
  const s = useScript(), r = s.request
  useEffect(() => { if (!useScript.getState().run && !useScript.getState().busy && !useScript.getState().from) void run() }, [])
  const steps = s.run ? flatten(s.run) : [], step = steps[s.at], phase = step && s.run!.phases[step.phase]
  const go = (at: number) => useScript.setState({ at: Math.max(0, Math.min(steps.length - 1, at)) })
  const example = EXAMPLES.find((e) => e.request === r)
  return (
    <>
      <Toolbar>
        {EXAMPLES.map((e) => <Button key={e.id} small aria-pressed={e === example} onClick={() => show(e)}>{e.title}</Button>)}
      </Toolbar>
      <div className="pad stack">
        {s.from ? <Note>Input {s.from.input + 1} of transaction <code>{s.from.txid.slice(0, 16)}…</code>, checked against that transaction.</Note>
          : example ? <p>{example.text} <span className="muted">{example.try}</span></p> : null}
        <Field label="Locking script" hint="What the coin demands. Write numbers, 'text', <hexadecimal data> or operations"><textarea className="input mono" rows={2} spellCheck={false} value={r.scriptPubKey} onChange={(e) => change({ scriptPubKey: e.target.value })} /></Field>
        <Field label="Unlocking script" hint="What the spender provides"><textarea className="input mono" rows={2} spellCheck={false} value={r.scriptSig} onChange={(e) => change({ scriptSig: e.target.value })} /></Field>
        <Field label="Witness, one item per line" hint="For SegWit and Taproot coins, in hexadecimal"><textarea className="input mono" rows={Math.min(4, Math.max(1, r.witness.length))} spellCheck={false} value={r.witness.join('\n')} onChange={(e) => change({ witness: e.target.value ? e.target.value.split('\n') : [] })} /></Field>
        <div className="row"><Button kind="primary" icon="play" disabled={s.busy} onClick={run}>Run</Button>
          {s.run && <Badge tone={s.run.ok ? 'good' : 'critical'}>{s.run.ok ? 'Unlocked' : 'Stays locked'}</Badge>}{s.run?.error && <span>{s.run.error.message} <code className="muted">{s.run.error.code}</code></span>}</div>
        {s.run?.ok && s.run.policy && <Note tone="warning">A block may contain this, but nodes do not pass it on: {s.run.policy.message} <code>{s.run.policy.code}</code></Note>}
        {s.error && <ErrorBox error={s.error} />}
        {step && phase && (
          <Section title={PHASES[phase.name]?.title ?? phase.name} actions={<div className="row"><Button small icon="stepBack" disabled={s.at === 0} aria-label="Step back" onClick={() => go(s.at - 1)}>Back</Button><Button small icon="stepOver" disabled={s.at === steps.length - 1} aria-label="Step forward" onClick={() => go(s.at + 1)}>Step</Button><span className="muted">{s.at + 1} of {steps.length}</span></div>}>
            <p className="muted">{PHASES[phase.name]?.text}</p>
            <div className="btc-script" onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); go(s.at + (e.key === 'ArrowDown' ? 1 : -1)) } }}>
              <ol aria-label="Operations">
                {steps.map((x, i) => (
                  <li key={i}>
                    {(i === 0 || steps[i - 1].phase !== x.phase) && <small>{PHASES[s.run!.phases[x.phase].name]?.title ?? s.run!.phases[x.phase].name}</small>}
                    <button type="button" className={cx(!x.executed && 'skipped', x.error && 'failed')} aria-current={i === s.at ? 'step' : undefined} onClick={() => go(i)}>{x.data ? readable(x.data) : x.op}</button>
                  </li>
                ))}
              </ol>
              <div className="stack">
                <p><b>{step.data ? 'Put data on the stack' : step.op}</b>{!step.executed && <> <Badge>Skipped</Badge></>}</p>
                <p className={step.error ? 'bad' : undefined}>{step.error ?? step.note}</p>
                <div className="btc-stacks"><Stack title="Stack before" items={step.before} /><Stack title="Stack after" items={step.stack} was={step.before} />{!!step.alt?.length && <Stack title="Second stack" items={step.alt} />}</div>
              </div>
            </div>
          </Section>
        )}
      </div>
    </>
  )
}

const Stack = ({ title, items, was }: { title: string; items: string[] | null; was?: string[] | null }) => (
  <div><h4>{title}</h4>
    {!items ? <p className="muted">Not recorded: this run is too long.</p> : items.length ? <ol className="btc-stack" aria-label={title}>{[...items].map((x, i) => ({ x, fresh: !!was && was[i] !== x })).reverse().map(({ x, fresh }, i) => <li key={i} className={cx('mono', fresh && 'fresh')} title={x || 'empty'}>{readable(x)}</li>)}</ol> : <p className="muted">Empty</p>}
  </div>
)
