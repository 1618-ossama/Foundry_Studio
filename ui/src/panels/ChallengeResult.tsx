// What the judge says about a fix, of a contract or of a script.
import { Icon } from '../components/Icon'
import { Note } from '../components/ui'
import type { Fixed } from './challenges-state'

/** `FunctionTest.test_aGiftCanBeWithdrawn()` as words; a script's cases are words already. */
const name = (t: string) => t.includes('.test') ? t.split('.')[1].replace(/^test_/, '').replace(/\(.*$/, '').replace(/([a-z0-9])(?=[A-Z])|([A-Z])(?=[A-Z][a-z])/g, '$1$2 ').toLowerCase() : t

export function FixResult({ f, what }: { f: Fixed; what: 'contract' | 'script' }) {
  const works = f.works.filter((t) => !t.ok), through = f.attacks.filter((t) => !t.blocked)
  const Thing = what === 'contract' ? 'The contract' : 'The script'
  return (
    <div className="stack">
      {f.ok ? <Note tone="good"><b>Fixed.</b> {Thing} does its job, and {f.attacks.length === 1 ? 'the attack fails' : `all ${f.attacks.length} attacks fail`}.</Note>
        : <Note tone="warning"><b>Not yet.</b> {f.broken ? (what === 'contract' ? `The contract can no longer be set up: ${f.broken}` : f.broken) : works.length ? `${Thing} no longer does everything it did.` : 'It can still be exploited.'}</Note>}
      {!f.ok && !f.broken && (
        <ul className="chl-list">
          {works.map((t) => <li key={t.test}><span className="bad"><Icon name="cross" size={12} /></span><span>Broken: {name(t.test)}{t.reason && <span className="muted"> ({t.reason})</span>}</span></li>)}
          {!works.length && <li><span className="good"><Icon name="check" size={12} /></span><span>It still does its job</span></li>}
          {through.map((t, i) => <li key={`${t.test}${i}`}><span className="bad"><Icon name="cross" size={12} /></span><span>{t.own ? 'Your own exploit still works' : 'Another way to use the same flaw still works'}</span></li>)}
          {!through.length && <li><span className="good"><Icon name="check" size={12} /></span><span>All attacks fail</span></li>}
        </ul>
      )}
    </div>
  )
}
