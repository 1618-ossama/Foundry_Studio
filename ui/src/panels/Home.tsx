import { useEffect, useState } from 'react'
import { toHex, type Hex } from 'viem'
import { call, isTauri, pickDirectory } from '../backend'
import { Button, Empty, ErrorBox, Field, Hash, Input, Section, Stat, Stats } from '../components/ui'
import { rpc } from '../lib/chain'
import { errText, eth, int, short } from '../lib/format'
import { adoptProject, build, closeProject, openFile, openPanel, openProblems, openProject, openTx, set, useBuild, useChainState, useStore, type Project, type TestRun } from '../store'
import { allTests, parseResult, testedNothing } from './tests-model'
import type { RpcBlock, RpcTx } from '../types'
import './Home.css'

interface Sample { id: string; title: string; description: string }

const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/'

/** Reports missing tools. Re-read whenever the dashboard is brought forward, e.g. after installing. */
function ToolNotice() {
  const focused = useStore((s) => (s.focusPanel?.id === 'home' ? s.focusPanel.at : 0))
  const [missing, setMissing] = useState<string[]>([])
  useEffect(() => {
    let live = true
    call<{ tools: { name: string; path: string | null }[] }>('toolchain.status')
      .then((s) => { if (live) setMissing(s.tools.filter((t) => !t.path).map((t) => t.name)) })
      .catch(() => {})
    return () => { live = false }
  }, [focused])
  if (!missing.length) return null
  return (
    <div className="note warning home-notice" role="alert">
      <span>Missing Foundry tools: <b>{missing.join(', ')}</b>. Building, testing and the local node need them.</span>
      <Button icon="gear" onClick={() => openPanel('settings')}>Set up in Settings</Button>
    </div>
  )
}

function Welcome() {
  const [samples, setSamples] = useState<Sample[] | null>(null)
  const [recent, setRecent] = useState<string[]>([])
  const [parent, setParent] = useState('')
  const [path, setPath] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    Promise.all([call<Sample[]>('project.samples'), call<string[] | null>('store.get', { key: 'recent' }), call('store.get', { key: 'settings' }), call<string | null>('app.projects')])
      .then(([s, r, settings, usual]) => {
        if (!live) return
        setSamples(s)
        setRecent(r ?? [])
        setParent((p) => p || (settings?.projectsDir ?? (r?.[0] ? parentOf(r[0]) : usual ?? '')))
      })
      .catch((e) => { if (live) setError(errText(e)) })
    return () => { live = false }
  }, [])

  const browse = async (title: string, start: string, use: (p: string) => void) => {
    const picked = await pickDirectory(title, start)
    if (picked) use(picked)
  }
  const create = async (sample: string) => {
    const dir = parent.trim().replace(/(.)\/+$/, '$1')
    if (!dir.startsWith('/')) throw new Error('Enter the full path of the folder to create the project in, starting with /.')
    let project: Project | undefined
    for (let n = 1; !project; n++) {
      try {
        project = await call<Project>('project.create', { sample, parent: dir, name: n === 1 ? sample : `${sample}-${n}` })
      } catch (e) {
        if (n >= 20 || !errText(e).endsWith('already exists')) throw e
      }
    }
    const settings = await call('store.get', { key: 'settings' })
    await call('store.set', { key: 'settings', value: { ...settings, projectsDir: dir } })
    await adoptProject(project)
    void build()
  }

  return (
    <div className="pad home">
      <ToolNotice />
      <p className="muted">Write, test and simulate Solidity contracts on a local Foundry toolchain. Open a project or start from a sample.</p>
      {error && <ErrorBox error={error} />}
      <Section title="New from a sample">
        <div className="row end">
          <Field label="Create in folder">
            <Input mono value={parent} onValue={setParent} placeholder="/home/you/projects" />
          </Field>
          {isTauri && <Button icon="folder" onClick={() => browse('Folder to create the project in', parent, setParent)}>Browse</Button>}
        </div>
        <p className="muted">{parent.trim() ? 'Each sample gets a folder of its own in there.' : 'Choose a folder first; each sample is created in its own subfolder there.'}</p>
        {!samples ? <p className="muted">Loading samples…</p> : (
          <ul className="home-rows">
            {samples.map((s) => (
              <li key={s.id}>
                <div><strong>{s.title}</strong><span className="muted">{s.description}</span></div>
                <Button kind={s.id === 'starter' ? 'primary' : undefined} disabled={!parent.trim()} aria-label={`Create ${s.title}`} onClick={() => create(s.id)}>Create</Button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Open a project">
        <div className="row end">
          <Field label="Folder with foundry.toml">
            <Input mono value={path} onValue={setPath} placeholder="/path/to/project" onKeyDown={(e) => { if (e.key === 'Enter' && path.trim()) e.currentTarget.closest('.row')?.querySelector<HTMLButtonElement>('[data-open]')?.click() }} />
          </Field>
          {isTauri && <Button icon="folder" onClick={() => browse('Open a Foundry project', path || parent, setPath)}>Browse</Button>}
          <Button data-open="" disabled={!path.trim()} onClick={() => openProject(path.trim())}>Open</Button>
        </div>
        {recent.length > 0 && (
          <ul className="home-rows">
            {recent.map((r) => (
              <li key={r}>
                <div><strong>{r.split('/').pop()}</strong><span className="muted mono">{r}</span></div>
                <Button aria-label={`Open ${r}`} onClick={() => openProject(r)}>Open</Button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  )
}

function summarize(run: TestRun) {
  const results = Object.values(run.result ?? {}).flatMap((suite: any) => Object.values<any>(suite?.test_results ?? {}))
  const count = (status: string) => results.filter((r) => r.status === status).length
  return { passed: count('Success'), failed: count('Failure'), skipped: count('Skipped'), nothing: allTests(parseResult(run.result ?? {})).filter(testedNothing).length }
}

function Chain() {
  const running = useStore((s) => s.node.running)
  const head = useStore((s) => s.head)
  const accounts = useStore((s) => s.accounts)
  const chain = useChainState()
  const [data, setData] = useState<{ txs: RpcTx[]; balances: bigint[] } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!running || !head) return setData(null)
    let live = true
    const top = Number(head.number)
    const numbers = Array.from({ length: Math.min(8, top + 1) }, (_, i) => top - i)
    Promise.all([
      Promise.all(numbers.map((n) => rpc<RpcBlock | null>('eth_getBlockByNumber', toHex(n), true))),
      Promise.all(accounts.slice(0, 4).map((a) => rpc<Hex>('eth_getBalance', a, 'latest'))),
    ])
      .then(([blocks, balances]) => {
        if (!live) return
        setData({ txs: blocks.flatMap((b) => [...(b?.transactions ?? [])].reverse()).slice(0, 8), balances: balances.map(BigInt) })
        setError(null)
      })
      .catch((e) => { if (live) setError(errText(e)) })
    return () => { live = false }
  }, [running, chain, accounts])

  if (!running) {
    return (
      <Section title="Local chain">
        <p className="muted">No node is running. Start Anvil to deploy, send transactions and debug them.</p>
        <div className="row"><Button icon="play" onClick={() => call('anvil.start', {})}>Start Anvil</Button></div>
      </Section>
    )
  }
  return (
    <>
      {error && <ErrorBox error={`Could not read the chain: ${error}. Check the node in the Node panel.`} />}
      <div className="cols">
        <Section title="Recent transactions" actions={<Button small kind="ghost" onClick={() => openPanel('chain')}>All blocks</Button>}>
          {!data ? <p className="muted">Loading…</p> : !data.txs.length ? <p className="muted">No transactions in the latest blocks. Deploy a contract to create one.</p> : (
            <ul className="home-txs">
              {data.txs.map((t) => (
                <li key={t.hash}>
                  <button type="button" onClick={() => openTx(t.hash)} title={t.hash}>
                    <span className="mono home-hash">{short(t.hash, 6)}</span>
                    <span className="muted">block {int(t.blockNumber ?? 0)}</span>
                    <span className="muted">{t.to ? `to ${short(t.to)}` : 'contract creation'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title="Accounts">
          {!accounts.length ? <p className="muted">This endpoint exposes no unlocked accounts.</p> : (
            <ul className="home-accounts">
              {accounts.slice(0, 4).map((a, i) => (
                <li key={a}><Hash value={a} /><span className="mono">{data?.balances[i] === undefined ? '' : eth(data.balances[i])}</span></li>
              ))}
              {accounts.length > 4 && <li className="muted">and {accounts.length - 4} more</li>}
            </ul>
          )}
        </Section>
      </div>
    </>
  )
}

function Dashboard({ project }: { project: Project }) {
  const contracts = useStore((s) => s.contracts)
  const warnings = useStore((s) => s.diagnostics.filter((d) => d.severity === 'warning').length)
  const built = useBuild()
  const building = useStore((s) => s.building)
  const run = useStore((s) => s.runs.reduce<TestRun | undefined>((a, b) => (!a || b.at > a.at ? b : a), undefined))
  const running = useStore((s) => s.node.running)
  const managed = useStore((s) => s.node.managed)
  const head = useStore((s) => s.head)
  const accounts = useStore((s) => s.accounts.length)

  // Dependencies, tests and scripts are not contracts the user deploys.
  const own = contracts.filter((c) => !c.test && !c.source.startsWith('lib/') && !c.source.startsWith('script/'))
  const failed = built.state === 'errors' || built.state === 'failed'
  const warned = `${warnings} warning${warnings === 1 ? '' : 's'}`
  const tests = run && summarize(run)

  return (
    <div className="pad home">
      <ToolNotice />
      <div className="row home-title">
        <div><h2>{project.name}</h2><span className="muted mono">{project.root}</span></div>
        <Button small kind="ghost" onClick={closeProject}>Close project</Button>
      </div>
      <Stats>
        <Stat label="Contracts" value={own.length} sub={building ? 'building…' : contracts.length ? undefined : 'build to list them'} />
        <Stat label="Last test run" value={tests ? `${tests.passed} passed, ${tests.failed} failed` : 'Not run'} sub={tests && `${run.label}${tests.nothing ? `, ${tests.nothing} tested nothing` : ''}${tests.skipped ? `, ${tests.skipped} skipped` : ''}`} />
        <Stat label="Last build" value={built.title} sub={built.state === 'ok' ? `${built.short}, ${warned}` : built.state === 'errors' ? warned : built.text} />
        <Stat label="Node" value={running ? `Block ${head ? int(head.number) : '…'}` : 'Stopped'} sub={running ? `${managed ? 'Anvil' : 'attached'}, ${accounts} accounts` : undefined} />
      </Stats>
      <div className="row">
        <Button kind="primary" icon="layers" disabled={building} onClick={() => build()}>{building ? 'Building…' : 'Build'}</Button>
        <Button icon="beaker" onClick={() => openPanel('tests')}>Tests</Button>
        <Button icon="code" onClick={() => openPanel('editor')}>Editor</Button>
        <Button icon="play" onClick={() => openPanel('interact')}>Deploy and call</Button>
        <Button icon="bug" onClick={() => openPanel('debugger')}>Debugger</Button>
        <Button icon="terminal" onClick={() => openPanel('terminal')}>Terminal</Button>
        {failed && <Button icon="warning" onClick={() => openProblems()}>Problems</Button>}
      </div>
      <Section title="Contracts">
        {!own.length ? <Empty title={building ? 'Building…' : failed ? 'The build failed' : 'No contracts built yet'}>{!building && <p>{failed ? 'Contracts are listed once the project builds.' : 'Build the project to list its contracts.'}</p>}</Empty> : (
          <ul className="home-rows">
            {own.map((c) => (
              <li key={`${c.source}:${c.name}`}>
                <div><strong>{c.name}</strong><span className="muted mono">{c.source}</span></div>
                <Button small kind="ghost" aria-label={`Open source of ${c.name}`} onClick={() => openFile(c.source)}>Source</Button>
                <Button small aria-label={`Interact with ${c.name}`} onClick={() => { set({ selectedContract: c.name }); openPanel('interact') }}>Interact</Button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Chain />
    </div>
  )
}

export default function Home() {
  const project = useStore((s) => s.project)
  return project ? <Dashboard project={project} /> : <Welcome />
}
