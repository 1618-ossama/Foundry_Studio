import { useState } from 'react'
import { create } from 'zustand'
import { Badge, Button, Check, cx, ErrorBox, Field, Input, Section, Select, Tabs } from '../components/ui'
import { runTool } from '../lib/chain'
import { errText } from '../lib/format'
import { useStore } from '../store'
import { buildArgs, type Command, COMMANDS, hidden, splitArgs } from './cast-commands'
import './Cast.css'

interface Run { id: number; args: string[]; code: number; stdout: string; stderr: string; ms: number }
/** Kept for the session, so closing the panel does not lose it. */
const useHistory = create<{ runs: Run[] }>(() => ({ runs: [] }))
let runId = 0

const shown = (args: string[]) => hidden(args)

async function execute(args: string[]) {
  const id = ++runId
  const start = performance.now()
  let r: { code: number; stdout: string; stderr: string }
  try {
    r = await runTool('cast', args)
  } catch (e) {
    r = { code: -1, stdout: '', stderr: (e as { detail?: string }).detail ?? errText(e) }
  }
  useHistory.setState((s) => ({ runs: [{ id, args, ...r, ms: Math.round(performance.now() - start) }, ...s.runs].slice(0, 50) }))
}

export default function Cast() {
  const [mode, setMode] = useState<'commands' | 'raw'>('commands')
  const runs = useHistory((s) => s.runs)
  return (
    <div className="fill cast">
      <Tabs value={mode} onValue={setMode} tabs={[{ id: 'commands', label: 'Commands' }, { id: 'raw', label: 'Raw arguments' }]} />
      <div className="grow">
        <div hidden={mode !== 'commands'}><Builder /></div>
        <div hidden={mode !== 'raw'}><Raw /></div>
        <div className="pad cast-history">
          <Section title="Session history" actions={runs.length > 0 && <Button small kind="ghost" onClick={() => useHistory.setState({ runs: [] })}>Clear</Button>}>
            {!runs.length && <span className="muted">Commands you run appear here with their output.</span>}
            {runs.map((r, i) => <Entry key={r.id} run={r} latest={i === 0} />)}
          </Section>
        </div>
      </div>
    </div>
  )
}

function Entry({ run, latest }: { run: Run; latest: boolean }) {
  const [toggled, setToggled] = useState<boolean | null>(null)
  const open = toggled ?? latest
  const ok = run.code === 0
  const out = ok ? run.stdout.replace(/^\n+/, '').trimEnd() : ''
  return (
    <div className="cast-entry">
      <button type="button" className="cast-entry-head" aria-expanded={open} onClick={() => setToggled(!open)}>
        <Badge tone={ok ? 'good' : 'critical'}>{ok ? 'OK' : 'Failed'}</Badge>
        <span className={cx('mono', !open && 'ellipsis')}>{shown(run.args)}</span>
      </button>
      {open && (
        <>
          {ok ? <div className="output cast-out" aria-live="polite">{out || <span className="muted">No output</span>}</div> : <ErrorBox error={`cast exited with ${run.code}. Check the arguments below.`} detail={run.stderr.trim() || run.stdout.trim()} />}
          {ok && run.stderr.trim() && <pre className="muted">{run.stderr.trim()}</pre>}
          <div className="row">
            <Button small icon="refresh" onClick={() => execute(run.args)}>Run again</Button>
            {out && <Button small icon="copy" onClick={() => navigator.clipboard.writeText(out)}>Copy output</Button>}
            <span className="muted">{run.ms} ms</span>
          </div>
        </>
      )}
    </div>
  )
}

function Preview({ args, disabled, reason }: { args: string[]; disabled?: boolean; reason?: string }) {
  return (
    <>
      <div className="output cast-preview" aria-label="Command preview">{shown(args)}</div>
      <div className="row">
        <Button kind="primary" icon="play" disabled={disabled} onClick={() => execute(args)}>Run</Button>
        <Button icon="copy" onClick={() => navigator.clipboard.writeText(hidden(args, '"$SECRET"'))}>Copy command</Button>
      </div>
      {reason && <span className="muted">{reason}</span>}
    </>
  )
}

function Builder() {
  const [query, setQuery] = useState('')
  const [id, setId] = useState('keccak')
  const [all, setAll] = useState<Record<string, Record<string, string>>>({})
  const url = useStore((s) => (s.node.running ? s.node.url : null))
  const cmd = COMMANDS.find((c) => c.id === id)!
  const values = all[id] ?? {}
  const setValue = (key: string, v: string) => setAll((a) => ({ ...a, [id]: { ...a[id], [key]: v } }))
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const found = COMMANDS.filter((c) => words.every((w) => `${c.id} ${c.summary} ${c.group}`.toLowerCase().includes(w)))
  const groups = [...new Set(found.map((c) => c.group))]

  let built: { args: string[]; missing: string[] } | undefined
  let error = ''
  try {
    built = buildArgs(cmd, values)
    if (cmd.node && url) built.args.splice(cmd.cmd.length, 0, '--rpc-url', url)
  } catch (e) {
    error = errText(e)
  }
  const reason = cmd.node && !url ? 'This command reads the chain. Start Anvil (top bar) to run it.' : built?.missing.length ? `Fill in: ${built.missing.join(', ')}` : undefined

  return (
    <div className="cast-builder">
      <div className="cast-catalogue">
        <Input aria-label="Search commands" placeholder="Search commands" value={query} onValue={setQuery} onKeyDown={(e) => e.key === 'Enter' && found[0] && setId(found[0].id)} />
        <div className="cast-commands">
          {groups.map((g) => (
            <div key={g} role="group" aria-label={g}>
              <h4>{g}</h4>
              {found.filter((c) => c.group === g).map((c) => (
                <button key={c.id} type="button" className={cx(c.id === id && 'on')} aria-pressed={c.id === id} title={c.summary} onClick={() => setId(c.id)}>
                  <span className="mono">{c.id}</span><small>{c.summary}</small>
                </button>
              ))}
            </div>
          ))}
          {!found.length && <span className="muted pad">No command matches. Use the Raw arguments tab.</span>}
        </div>
      </div>
      <div className="pad">
        <div><h3 className="mono">cast {cmd.id}</h3><span className="muted">{cmd.summary}</span></div>
        {cmd.fields.map((f) => (
          <Control key={`${id}:${f.key}`} field={f} value={values[f.key] ?? ''} onValue={(v) => setValue(f.key, v)} onSubmit={() => built && !reason && void execute(built.args)} />
        ))}
        {error && <ErrorBox error={error} />}
        {built && <Preview args={built.args} disabled={!!reason} reason={reason} />}
      </div>
    </div>
  )
}

function Control({ field: f, value, onValue, onSubmit }: { field: Command['fields'][number]; value: string; onValue: (v: string) => void; onSubmit: () => void }) {
  if (f.kind === 'check') return <Check checked={!!value} onValue={(v) => onValue(v ? 'yes' : '')}>{f.label}</Check>
  return (
    <Field label={f.optional ? `${f.label} (optional)` : f.label} hint={f.kind === 'list' ? 'Separated by spaces; quote values that contain spaces' : f.kind === 'secret' ? 'Other programs on this computer can see it while Cast runs' : undefined}>
      {f.kind === 'select'
        ? <Select value={value || f.options![0]} onValue={onValue} options={f.options!} />
        : <Input mono type={f.kind === 'secret' ? 'password' : 'text'} value={value} placeholder={f.placeholder} onValue={onValue} onKeyDown={(e) => e.key === 'Enter' && onSubmit()} />}
    </Field>
  )
}

function Raw() {
  const [text, setText] = useState('')
  const url = useStore((s) => (s.node.running ? s.node.url : null))
  let args: string[] = []
  let error = ''
  try {
    args = splitArgs(text)
    if (args[0] === 'cast') args = args.slice(1)
    const known = COMMANDS.some((c) => c.node && c.id === args[0])
    if (known && url && !args.some((a) => a === '-r' || a.startsWith('--rpc-url'))) args.splice(1, 0, '--rpc-url', url)
  } catch (e) {
    error = errText(e)
  }
  return (
    <div className="pad">
      <Field label="Arguments to cast" hint="Quotes group words. No shell runs, so variables, pipes and globs are passed literally.">
        <textarea className="input mono" rows={3} spellCheck={false} value={text} placeholder={'to-unit 1ether gwei'} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && args.length && !error) void execute(args) }} />
      </Field>
      {error && <ErrorBox error={error} />}
      {!error && args.length > 0 && <Preview args={args} />}
    </div>
  )
}
