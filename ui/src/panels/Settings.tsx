import { useCallback, useEffect, useState } from 'react'
import pkg from '../../package.json'
import { call, isTauri, pickDirectory } from '../backend'
import { Badge, Button, Empty, ErrorBox, Field, Input, KV, Note, Section, Select } from '../components/ui'
import { runTool } from '../lib/chain'
import { errText } from '../lib/format'
import { setSize, SIZES, useSize } from '../lib/size'
import { Access } from '../plugins/Access'
import type { PluginInfo } from '../plugins/decoders'
import { reloadPlugins, usePlugins } from '../plugins/registry'
import { openPanel, toast, useStore } from '../store'
import Notices from './settings-notices'
import './Settings.css'

interface Toolchain {
  tools: { name: string; path: string | null; version: string | null; source: string | null }[]
  foundryup: string | null
  solc: string[]
  data_dir: string
  /** The Foundry release this app was tested with. */
  tested: string
}
/** Earlier release lines the app is still known to work with. */
const STILL_KNOWN = ['1.10']
/** Whether a version is of a release line the app is known to work with. Others often work, and may not. */
export const sameLine = (version: string, tested: string) => {
  const line = (v: string) => /(\d+)\.(\d+)/.exec(v)?.[0]
  const of = line(version)
  return of === line(tested) || STILL_KNOWN.includes(of ?? '')
}
/** What is wrong with the four tools as a set. They are found one by one, so they may come from different releases. */
export function mixed(tools: { name: string; path: string | null; version: string | null }[]): string | undefined {
  // `1.10.1-stable (abc 2026-01-01)`: builds of one release may be told apart by what follows the number.
  const release = (v: string) => /\d+\.\d+\.\d+(-[\w.]+)?/.exec(v)?.[0] ?? v
  const by = new Map<string, string[]>()
  for (const t of tools) if (t.path && t.version) by.set(release(t.version), [...(by.get(release(t.version)) ?? []), t.name])
  if (by.size < 2) return
  return [...by].map(([v, names]) => `${names.join(', ')} ${v}`).join('; ')
}
type PluginCommand = PluginInfo['commands'][number]

const SOURCES: Record<string, string> = { settings: 'Custom folder', foundryup: 'foundryup', PATH: 'PATH', bundled: 'Bundled with the app' }
// getfoundry.sh's installer, split into steps so it can be read before it runs.
const INSTALL = `curl -L https://foundry.paradigm.xyz -o foundry-install.sh
less foundry-install.sh
bash foundry-install.sh
foundryup`

function Copyable({ text }: { text: string }) {
  return (
    <div className="set-copy">
      <pre className="output">{text}</pre>
      <Button small icon="copy" onClick={async () => { await navigator.clipboard.writeText(text); toast('info', 'Copied') }}>Copy</Button>
    </div>
  )
}

function ToolchainSection({ status, reload }: { status: Toolchain; reload: () => Promise<void> }) {
  const [dir, setDir] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void call('store.get', { key: 'settings' }).then((s) => { if (live) setDir(s?.foundryDir ?? '') })
    return () => { live = false }
  }, [])

  const save = async (value = dir ?? '') => {
    const settings = await call('store.get', { key: 'settings' })
    await call('store.set', { key: 'settings', value: { ...settings, foundryDir: value.trim() } })
    await reload()
  }
  const browse = async () => {
    const picked = await pickDirectory('Folder containing forge, cast, anvil and chisel', dir ?? '')
    if (picked) { setDir(picked); await save(picked) }
  }
  // From the store, so that the run is still on screen after the panel has been closed and reopened.
  const job = useStore((s) => s.jobs.findLast((j) => j.tool === 'foundryup'))
  const updating = !!job && job.code === undefined
  const [failure, setFailure] = useState<{ message: string; detail?: string } | null>(null)
  const update = async () => {
    setFailure(null)
    try {
      await call('toolchain.update')
      toast('info', 'foundryup finished')
    } catch (e) {
      if ((e as { kind?: string }).kind === 'cancelled') toast('note', 'Update cancelled')
      else setFailure({ message: errText(e), detail: (e as { detail?: string }).detail })
    }
    await reload()
  }
  const missing = status.tools.filter((t) => !t.path)
  const custom = status.tools.some((t) => t.source === 'settings')

  return (
    <Section title="Toolchain" actions={<div className="row"><Button small icon="refresh" onClick={reload}>Recheck</Button>{status.foundryup && <Button small disabled={updating} onClick={update}>Update Foundry</Button>}</div>}>
      <ul className="set-tools">
        {status.tools.map((t) => (
          <li key={t.name}>
            <strong>{t.name}</strong>
            {t.path ? <Badge tone="good">{t.version ?? 'Version unknown'}</Badge> : <Badge tone="critical">Not found</Badge>}
            {t.path && <span className="muted">{SOURCES[t.source ?? ''] ?? t.source}: <span className="mono">{t.path}</span></span>}
          </li>
        ))}
      </ul>
      {status.tools.some((t) => t.version && !sameLine(t.version, status.tested)) && <Note tone="warning">This app was tested with Foundry {status.tested}. With another release some answers may have a form it does not know; it then says so and shows nothing.</Note>}
      {mixed(status.tools) && <Note tone="warning">The tools are of different releases: {mixed(status.tools)}. They are looked for one by one, first in the custom folder, then in ~/.foundry/bin, then in PATH. A folder that lacks one of them leaves it to the next. Use one release for all four.</Note>}
      {updating && (
        <div className="stack">
          <div className="row"><Badge tone="info"><span className="spinner" />Updating</Badge><span className="muted">foundryup is downloading Foundry. This can take several minutes.</span><Button small icon="stop" onClick={() => call('job.cancel', { id: job.id })}>Cancel update</Button></div>
          <pre className="output set-output">{job.lines.map((l) => l.line).filter((l) => l.trim()).slice(-6).join('\n') || 'Waiting for output…'}</pre>
        </div>
      )}
      {failure && <ErrorBox error={failure.message} detail={failure.detail} />}
      <div className="row end">
        <Field label="Custom Foundry folder">
          <Input mono value={dir ?? ''} onValue={setDir} disabled={dir === null} placeholder="Empty: ~/.foundry/bin, then PATH" onKeyDown={(e) => e.key === 'Enter' && void save()} />
        </Field>
        {isTauri && <Button icon="folder" onClick={browse}>Browse</Button>}
        <Button disabled={dir === null} onClick={() => save()}>Save and recheck</Button>
      </div>
      {!!dir?.trim() && !custom && <p className="set-warning"><Badge tone="warning">Custom folder unused</Badge> No tools are being taken from it. If you have saved it, choose the folder that contains the forge executable itself (usually a bin folder), or clear the field.</p>}
      <p className="muted">
        {status.solc.length ? <>Solidity compilers on disk (builds with these work offline): <span className="mono">{status.solc.join(', ')}</span></> : 'No Solidity compiler is on disk yet. The first build downloads one, so it needs a network connection.'}
      </p>
      {(missing.length > 0 || !status.foundryup) && (
        <div className="stack">
          <h3>{missing.length ? 'Install Foundry' : 'Installing foundryup'}</h3>
          <p className="muted">Run these in your own terminal; the app does not run remote scripts itself. They follow the official installer from getfoundry.sh. If your shell cannot find foundryup, open a new terminal before the last command, then press Recheck.</p>
          <Copyable text={INSTALL} />
        </div>
      )}
    </Section>
  )
}

function Command({ command, off }: { command: PluginCommand; /** Its plugin is not enabled. */ off: boolean }) {
  const [values, setValues] = useState(() => Object.fromEntries(command.inputs.map((i) => [i.name, i.default ?? ''])))
  const [result, setResult] = useState<{ code?: number; stdout?: string; stderr?: string; error?: string; detail?: string } | null>(null)
  const argv = command.args.map((a) => command.inputs.reduce((s, i) => s.split(`\${${i.name}}`).join(values[i.name]), a))
  const run = async () => {
    setResult(null)
    try {
      setResult(await runTool(command.tool, argv))
    } catch (e) {
      setResult({ error: errText(e), detail: (e as { detail?: string }).detail })
    }
  }
  return (
    <div className="set-command">
      <strong>{command.title}</strong>
      {command.inputs.map((i) => (
        <Field key={i.name} label={i.label ?? i.name}>
          <Input mono value={values[i.name]} onValue={(v) => setValues((s) => ({ ...s, [i.name]: v }))} onKeyDown={(e) => e.key === 'Enter' && !off && void run()} />
        </Field>
      ))}
      <code className="set-argv">{[command.tool, ...argv.map((a) => (/^[\w./:=@,-]+$/.test(a) ? a : JSON.stringify(a)))].join(' ')}</code>
      <div className="row"><Button icon="play" aria-label={`Run ${command.title}`} disabled={off} title={off ? 'Enable the plugin first' : undefined} onClick={run}>Run</Button></div>
      {result?.error && <ErrorBox error={result.error} detail={result.detail} />}
      {result && !result.error && (
        <>
          <div><Badge tone={result.code === 0 ? 'good' : 'critical'}>{result.code === 0 ? 'Succeeded' : `Failed with exit code ${result.code}`}</Badge></div>
          <pre className="output set-output">{[result.stdout, result.stderr].filter((s) => s?.trim()).join('\n') || '(no output)'}</pre>
        </>
      )}
    </div>
  )
}

function PluginsSection({ dataDir }: { dataDir: string }) {
  const project = useStore((s) => s.project?.root)
  const { plugins, error, decoded } = usePlugins()
  useEffect(() => void reloadPlugins(), [])
  return (
    <Section title="Plugins" actions={<Button small icon="refresh" onClick={reloadPlugins}>Reload</Button>}>
      <p className="muted">
        A plugin is a folder with a <span className="mono">plugin.json</span> that adds forge, cast, anvil or chisel commands, lessons, names for trace data, and views. Nothing of it is used until you enable it, and changing its files turns it off again. Put folders in <span className="mono set-path">{dataDir}/plugins</span>.
      </p>
      <p className="muted">{project ? <>Commands run in <span className="mono set-path">{project}</span>.</> : 'No project is open, so commands that need one will fail.'} </p>
      {error && <ErrorBox error={error} />}
      {plugins && !plugins.length && <p>No plugins installed.</p>}
      {plugins?.map((p) => (
        <article key={p.id} className="set-plugin">
          <div className="row"><h3>{p.name || p.id}</h3>{p.version && <span className="muted">{p.version}</span>}{p.error && <Badge tone="critical">Failed to load</Badge>}</div>
          {p.description && <p className="muted">{p.description}</p>}
          {p.error && <ErrorBox error={`${p.error}. Fix ${p.id}/plugin.json, then press Reload.`} />}
          {p.view_error && <ErrorBox error={`Views unavailable: ${p.view_error}. Fix the plugin in ${p.id}, then press Reload.`} />}
          <Access plugin={p} />
          {p.state === 'on' && p.views.length > 0 && <div className="row"><Button small onClick={() => openPanel('plugins')}>Open views</Button></div>}
          {p.decoders?.length > 0 && <p className="muted">Names trace data: {p.decoders.map((d) => d.name).join(', ')}.</p>}
          {decoded.problems[p.id] && <ErrorBox error="Some ABI entries of the decoders were ignored." detail={decoded.problems[p.id].join('\n')} />}
          {p.commands?.map((c) => <Command key={c.title} command={c} off={p.state !== 'on'} />)}
        </article>
      ))}
    </Section>
  )
}

function AppearanceSection() {
  const size = useSize((s) => s.size)
  return (
    <Section title="Appearance">
      <div className="row set-size">
        <Field label="Text size" hint="Ctrl+= makes it larger, Ctrl+- smaller, Ctrl+0 sets it back to 100 %.">
          <Select value={String(size)} onValue={(v) => void setSize(Number(v))} options={SIZES.map((s) => ({ value: String(s), label: `${s} %` }))} />
        </Field>
      </div>
    </Section>
  )
}

export default function Settings() {
  const [status, setStatus] = useState<Toolchain | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    try {
      setStatus(await call<Toolchain>('toolchain.status'))
      setError(null)
    } catch (e) {
      setError(errText(e))
    }
  }, [])
  useEffect(() => void load(), [load])

  if (!status) return error ? <div className="pad"><ErrorBox error={error} /><div className="row"><Button icon="refresh" onClick={load}>Try again</Button></div></div> : <Empty title="Checking the toolchain…" />
  return (
    <div className="pad set">
      {error && <ErrorBox error={error} />}
      <AppearanceSection />
      <ToolchainSection status={status} reload={load} />
      <PluginsSection dataDir={status.data_dir} />
      <Section title="About">
        <KV rows={[['Foundry Studio', pkg.version], ['Data folder', <span className="mono">{status.data_dir}</span>]]} />
        <p className="muted">The app sends no telemetry. It uses the network only to fork a remote chain you name, to download Solidity compilers, and to update Foundry when you press Update. Commands you type yourself, plugins and tests in your project do whatever they say.</p>
        <p className="muted">Built on open-source software under its own licences: Foundry, Tauri (MIT or Apache-2.0); React, Monaco, xterm.js, viem, Dockview, React Flow, marked (MIT); IBM Plex fonts (SIL OFL 1.1). The AppImage also carries WebKitGTK and GTK (LGPL).</p>
        <Notices />
      </Section>
    </div>
  )
}
