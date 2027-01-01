import { useCallback, useEffect, useState } from 'react'
import { isAddress, parseEther, toHex } from 'viem'
import { call } from '../backend'
import { Badge, Button, Empty, ErrorBox, Field, Hash, Input, Note, Section, Select, Stat, Stats, Toolbar } from '../components/ui'
import { rpc } from '../lib/chain'
import { dateTime, errText, eth, int, time, wad } from '../lib/format'
import { CHOICES, holds, storing, upgrade, upgradeDate } from '../lib/upgrades'
import { get, labelAddress, set, toast, useChainState, useStore } from '../store'
import type { Hex, RpcBlock } from '../types'
import {
  BLANK, BUILT_IN, deleteScenario, listScenarios, loadScenario, readMining, revertSnapshot, saveScenario, setMining,
  takeSnapshot, toConfig, useNode, type Draft, type Mining, type ScenarioRef,
} from './node-state'
import './Node.css'

export default function Node() {
  const running = useStore((s) => s.node.running)
  return running ? <Running /> : <Configure />
}

// ---- stopped ----

type Preset = { name: string; draft: Partial<Draft> }

function Configure() {
  const draft = useNode((s) => s.draft)
  const [saved, setSaved] = useState<Preset[]>([])
  const [chosen, setChosen] = useState('0')
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [error, setError] = useState<{ text: string; detail?: string } | null>(null)

  useEffect(() => {
    let live = true
    call<Preset[] | null>('store.get', { key: 'node-presets' }).then((p) => live && setSaved(p ?? []), () => {})
    return () => { live = false }
  }, [])

  const { config, errors } = toConfig(draft)
  const invalid = Object.keys(errors).length > 0
  const all = [...BUILT_IN, ...saved]
  const rules = upgrade(draft.hardfork)
  const field = (key: keyof Draft, label: string, placeholder: string, mono = false, hint?: string) => (
    <Field label={label} error={errors[key]} hint={hint}>
      <Input value={draft[key]} placeholder={placeholder} mono={mono} onValue={(v) => useNode.setState({ draft: { ...draft, [key]: v } })} />
    </Field>
  )
  const attempt = async (f: () => Promise<unknown>) => {
    setError(null)
    try {
      await f()
    } catch (e) {
      setError({ text: errText(e), detail: (e as { detail?: string }).detail })
    }
  }
  const persist = async (next: Preset[]) => {
    await call('store.set', { key: 'node-presets', value: next })
    setSaved(next)
  }

  return (
    <form className="pad" onSubmit={(e) => e.preventDefault()}>
      <Section title="Start a local node">
        <div className="row end">
          <Field label="Preset">
            <Select value={chosen} onValue={(v) => { setChosen(v); useNode.setState({ draft: { ...BLANK, ...all[Number(v)].draft } }) }}
              options={all.map((p, i) => ({ value: String(i), label: i < BUILT_IN.length ? p.name : `Saved: ${p.name}` }))} />
          </Field>
          {Number(chosen) >= BUILT_IN.length && (
            <Button kind="danger" onClick={async () => { await persist(saved.filter((_, i) => i !== Number(chosen) - BUILT_IN.length)); setChosen('0') }}>Delete</Button>
          )}
        </div>
        <div className="node-grid">
          {field('port', 'Port', '8545')}
          {field('chainId', 'Chain ID', '31337')}
          {field('accounts', 'Accounts', '10')}
          {field('balance', 'Balance each (ETH)', '10000')}
          {field('blockTime', 'Block time (s)', 'on every tx')}
          {field('gasLimit', 'Block gas limit', '30000000', false, rules && holds('state', rules) ? `The code of the largest contract takes ${int(storing(holds('code', rules)!, rules)[0])}` : undefined)}
          {field('baseFee', 'Base fee (gwei)', '1')}
          <Field label="Hardfork" hint={rules?.since ? `On mainnet from ${upgradeDate(rules)}` : undefined}>
            <Select value={draft.hardfork} onValue={(v) => useNode.setState({ draft: { ...draft, hardfork: v } })}
              options={[{ value: '', label: draft.forkUrl.trim() ? 'As the forked chain has' : 'Anvil’s default' }, ...CHOICES]} />
          </Field>
        </div>
        {field('forkUrl', 'Fork from RPC URL', 'no fork', true)}
        {draft.forkUrl.trim() && field('forkBlock', 'Fork at block', 'latest')}
        {field('mnemonic', 'Mnemonic (for testing only)', 'test test … junk', true)}
        {error && <ErrorBox error={error.text} detail={error.detail} />}
        <div className="row">
          <Button kind="primary" icon="play" disabled={invalid} onClick={() => attempt(() => call('anvil.start', config))}>Start</Button>
        </div>
        <div className="row end">
          <Field label="Save this configuration as"><Input value={name} onValue={setName} placeholder="name" /></Field>
          <Button disabled={!name.trim() || invalid} onClick={async () => {
            const next = [...saved.filter((p) => p.name !== name.trim()), { name: name.trim(), draft }]
            await persist(next)
            setChosen(String(BUILT_IN.length + next.length - 1))
            setName('')
            toast('info', 'Configuration saved')
          }}>Save</Button>
        </div>
      </Section>
      <Section title="Attach to existing RPC">
        <div className="row end">
          <Field label="RPC URL"><Input value={url} onValue={setUrl} mono placeholder="http://127.0.0.1:8545" /></Field>
          <Button disabled={!url.trim()} onClick={() => attempt(() => call('anvil.attach', { url: url.trim() }))}>Attach</Button>
        </div>
      </Section>
    </form>
  )
}

// ---- running ----

interface Status { chainId: number; block: number; timestamp: Hex; baseFee?: Hex; nextBaseFee?: Hex; hardfork?: string; fork?: string | null }
interface Pending { from: string; to: string | null; nonce: Hex; value: Hex; hash: Hex; queued: boolean }
type Pool = Record<'pending' | 'queued', Record<string, Record<string, Omit<Pending, 'queued'>>>>

/** What the connected node is and is doing now; refreshed on changes and every two seconds. */
function useChain() {
  const chain = useChainState()
  const url = useStore((s) => s.node.url)
  const [client, setClient] = useState<string>()
  const [status, setStatus] = useState<Status>()
  const [mining, setMode] = useState<Mining>()
  const [pool, setPool] = useState<Pending[] | string>([])
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    const t = setInterval(reload, 2000)
    return () => clearInterval(t)
  }, [reload])

  useEffect(() => {
    let live = true
    const load = async () => {
      const version = await rpc<string>('web3_clientVersion').catch(() => 'an unidentified client')
      const anvil = version.startsWith('anvil/')
      const [chainId, block, info, mode, content] = await Promise.all([
        rpc<Hex>('eth_chainId'),
        rpc<RpcBlock>('eth_getBlockByNumber', 'latest', false),
        anvil ? rpc<{ hardFork: string; environment: { baseFee: Hex | number }; forkConfig: { forkUrl: string | null } }>('anvil_nodeInfo') : undefined,
        anvil ? readMining() : undefined,
        rpc<Pool>('txpool_content').catch((e) => errText(e)),
      ])
      if (!live) return
      setClient(version)
      setStatus({
        chainId: Number(chainId), block: Number(block.number), timestamp: block.timestamp, baseFee: block.baseFeePerGas,
        nextBaseFee: info && toHex(BigInt(info.environment.baseFee)), hardfork: info?.hardFork, fork: info?.forkConfig.forkUrl,
      })
      setMode(mode)
      setPool(typeof content === 'string' ? content : (['pending', 'queued'] as const).flatMap((k) =>
        Object.values(content[k] ?? {}).flatMap((byNonce) => Object.values(byNonce).map((t) => ({ ...t, queued: k === 'queued' })))))
      setError(null)
    }
    load().catch((e) => live && setError(errText(e)))
    return () => { live = false }
  }, [chain, url, tick])

  return { client, status, mining, pool, error, reload }
}

const address = (text: string): Hex => {
  const t = text.trim()
  if (!isAddress(t, { strict: false })) throw new Error('Enter a 0x address of 40 hex characters.')
  return t as Hex
}
const positive = (text: string, what: string) => {
  const n = Number(text)
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${what} must be a whole number of at least 1.`)
  return n
}

function Running() {
  const managed = useStore((s) => s.node.managed)
  const url = useStore((s) => s.node.url)
  const { client, status, mining, pool, error, reload } = useChain()
  const anvil = client?.startsWith('anvil/') ?? false

  /** Runs a control, then refreshes; failures reach the Button, which toasts them. */
  const act = (f: () => Promise<unknown>) => async () => {
    try {
      await f()
    } finally {
      reload()
    }
  }

  return (
    <div className="fill">
      <Toolbar>
        <Badge tone="good">{managed ? 'Running' : 'Attached'}</Badge>
        <span className="mono muted ellipsis node-url" title={url ?? ''}>{url}</span>
        <Button small icon="stop" onClick={() => call('anvil.stop')}>{managed ? 'Stop' : 'Detach'}</Button>
      </Toolbar>
      <div className="grow">
        <div className="pad">
          {error && <ErrorBox error={`Cannot read the node: ${error}`} detail="Check that it is still running, or detach and start a local one." />}
          {!status ? (!error && <Empty title="Reading the node…" />) : (
            <>
              <Stats>
                <Stat label="Chain ID" value={status.chainId} />
                <Stat label="Block" value={<b data-testid="block">{int(status.block)}</b>} />
                <Stat label="Block time" value={time(status.timestamp).split(', ')[1]} sub={time(status.timestamp).split(', ')[0]} />
                <Stat label="Base fee" value={status.baseFee ? gwei(status.baseFee) : '—'} sub={status.nextBaseFee && `next ${gwei(status.nextBaseFee)}`} />
                <Stat label="Hardfork" value={status.hardfork ?? '—'} />
              </Stats>
              {status.fork && <p className="muted ellipsis" title={status.fork}>Forked from {status.fork}</p>}
              {!anvil && <Note tone="warning">This node is {client}. The controls below that are greyed out use Anvil-only RPC methods. Start a local Anvil node to use them.</Note>}
              <fieldset className="node-controls" disabled={!anvil}>
                <Controls mining={mining} act={act} />
              </fieldset>
              <PendingPool pool={pool} canMine={anvil} act={act} />
              <fieldset className="node-controls" disabled={!anvil}>
                <Scenarios act={act} />
              </fieldset>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

const gwei = (wei: Hex) => `${(Number(BigInt(wei)) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 3 })} gwei`
type Act = (f: () => Promise<unknown>) => () => Promise<void>

function Controls({ mining, act }: { mining?: Mining; act: Act }) {
  const accounts = useStore((s) => s.accounts)
  const labels = useStore((s) => s.labels)
  const { snapshots, impersonated } = useNode()
  const [blocks, setBlocks] = useState('1')
  const [interval, setSeconds] = useState('5')
  const [seconds, setJump] = useState('600')
  const [fee, setFee] = useState('50')
  const [who, setWho] = useState('')
  const [amount, setAmount] = useState('100')
  const [pretend, setPretend] = useState('')
  const [snapName, setSnapName] = useState('')
  const [depth, setDepth] = useState('2')

  const advance = (s: number) => act(async () => {
    await rpc('evm_increaseTime', s)
    await rpc('evm_mine')
    toast('info', `Time advanced by ${int(s)} seconds and a block was mined`)
  })

  return (
    <>
      <Section title="Mining">
        <div className="row end">
          <Field label="Blocks"><Input value={blocks} onValue={setBlocks} inputMode="numeric" /></Field>
          <Button onClick={act(() => rpc('anvil_mine', toHex(positive(blocks, 'Blocks'))))}>Mine</Button>
        </div>
        <Field label="Mining mode">
          <Select value={mining?.mode ?? 'auto'} onValue={(mode) => void act(() => setMining(mode === 'interval' ? { mode, seconds: positive(interval, 'Interval') } : { mode: mode as 'auto' | 'manual' }))().catch((e) => toast('error', errText(e)))}
            options={[{ value: 'auto', label: 'Automine: a block per transaction' }, { value: 'interval', label: mining?.mode === 'interval' ? `Interval: a block every ${mining.seconds} s` : 'Interval: a block every few seconds' }, { value: 'manual', label: 'Manual: transactions wait until you mine' }]} />
        </Field>
        <div className="row end">
          <Field label="Interval (s)"><Input value={interval} onValue={setSeconds} inputMode="numeric" /></Field>
          <Button onClick={act(() => setMining({ mode: 'interval', seconds: positive(interval, 'Interval') }))}>Set interval</Button>
        </div>
      </Section>

      <Section title="Time travel">
        <div className="row">
          <Button onClick={advance(3600)}>+1 hour</Button>
          <Button onClick={advance(86_400)}>+1 day</Button>
        </div>
        <div className="row end">
          <Field label="Seconds"><Input value={seconds} onValue={setJump} inputMode="numeric" /></Field>
          <Button onClick={act(() => advance(positive(seconds, 'Seconds'))())}>Advance</Button>
        </div>
      </Section>

      <Section title="Gas price">
        <div className="row end">
          <Field label="Next block’s base fee (gwei)"><Input value={fee} onValue={setFee} inputMode="decimal" /></Field>
          <Button onClick={act(async () => {
            const n = Number(fee)
            if (!fee.trim() || !(n >= 0)) throw new Error('Base fee must be 0 gwei or more.')
            await rpc('anvil_setNextBlockBaseFeePerGas', toHex(BigInt(Math.round(n * 1e9))))
          })}>Set</Button>
        </div>
      </Section>

      <Section title="Accounts">
        <datalist id="node-accounts">{accounts.map((a) => <option key={a} value={a}>{labels[a.toLowerCase()]?.name}</option>)}</datalist>
        <Field label="Address"><Input value={who} onValue={setWho} mono list="node-accounts" placeholder="0x…" /></Field>
        <div className="row end">
          <Field label="Balance (ETH)"><Input value={amount} onValue={setAmount} inputMode="decimal" /></Field>
          <Button onClick={act(async () => {
            const to = address(who)
            await rpc('anvil_setBalance', to, toHex(parseEther(amount.trim())))
            toast('info', `Balance is now ${eth(BigInt(await rpc<Hex>('eth_getBalance', to, 'latest')))}`)
          })}>Set balance</Button>
        </div>
        <div className="row end">
          <Field label="Impersonate address" hint="Send transactions as any address. It needs ETH for gas."><Input value={pretend} onValue={setPretend} mono placeholder="0x…" /></Field>
        </div>
        <div className="row">
          <Button onClick={act(async () => {
            const a = address(pretend)
            await rpc('anvil_impersonateAccount', a)
            if (!get().labels[a.toLowerCase()]) labelAddress(a, `Impersonated ${a.slice(2, 6)}`)
            if (!get().accounts.some((x) => x.toLowerCase() === a.toLowerCase())) {
              set((s) => ({ accounts: [...s.accounts, a] }))
              useNode.setState((s) => ({ impersonated: [...s.impersonated, a] }))
            }
            setPretend('')
          })}>Impersonate</Button>
        </div>
        {impersonated.map((a) => (
          <div className="node-item" key={a}>
            <Hash value={a} />
            <Button small onClick={act(async () => {
              await rpc('anvil_stopImpersonatingAccount', a)
              set((s) => ({ accounts: s.accounts.filter((x) => x !== a) }))
              useNode.setState((s) => ({ impersonated: s.impersonated.filter((x) => x !== a) }))
            })}>Stop impersonating</Button>
          </div>
        ))}
      </Section>

      <Section title="Snapshots">
        <div className="row end">
          <Field label="Snapshot name"><Input value={snapName} onValue={setSnapName} placeholder="optional" /></Field>
          <Button onClick={act(async () => { await takeSnapshot(snapName.trim()); setSnapName('') })}>Take snapshot</Button>
        </div>
        {snapshots.length === 0 && <p className="muted">None yet. A snapshot lets you rewind the chain to this moment; reverting removes any taken after it.</p>}
        {snapshots.map((s) => (
          <div className="node-item" key={s.id} data-testid="snapshot">
            <span className="ellipsis">{s.name} <span className="muted">block {int(s.block)}</span></span>
            <Button small onClick={act(async () => {
              const dropped = await revertSnapshot(s)
              toast('info', `Reverted to “${s.name}”${dropped ? `; ${dropped} later snapshot${dropped > 1 ? 's' : ''} no longer exist${dropped > 1 ? '' : 's'}` : ''}`)
            })}>Revert</Button>
          </div>
        ))}
      </Section>

      <Section title="Reorg">
        <div className="row end">
          <Field label="Depth (blocks)" hint="Replaces the last blocks with empty ones; their transactions disappear."><Input value={depth} onValue={setDepth} inputMode="numeric" /></Field>
        </div>
        <div className="row">
          <Button onClick={act(async () => {
            const n = positive(depth, 'Depth')
            await rpc('anvil_reorg', n, [])
            toast('info', `Replaced the last ${n} block${n > 1 ? 's' : ''}`)
          })}>Reorg chain</Button>
        </div>
      </Section>
    </>
  )
}

function PendingPool({ pool, canMine, act }: { pool: Pending[] | string; canMine: boolean; act: Act }) {
  if (typeof pool === 'string') return <Section title="Pending pool"><p className="muted">This node does not expose its pool: {pool}</p></Section>
  return (
    <Section title={`Pending pool (${pool.length})`} actions={<Button small disabled={!canMine || !pool.length} onClick={act(() => rpc('anvil_mine', '0x1'))}>Mine block</Button>}>
      {pool.length === 0 ? <p className="muted">Empty. In manual or interval mining, sent transactions wait here.</p> : (
        <table className="table">
          <thead><tr><th>From → to</th><th className="num">Nonce</th><th className="num">ETH</th></tr></thead>
          <tbody>
            {pool.map((t) => (
              <tr key={t.hash}>
                <td><Hash value={t.from} /> → {t.to ? <Hash value={t.to} /> : <span className="muted">deploy</span>}{t.queued && <> <Badge tone="warning">queued: nonce gap</Badge></>}</td>
                <td className="num">{Number(t.nonce)}</td>
                <td className="num">{wad(BigInt(t.value), 4)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  )
}

function Scenarios({ act }: { act: Act }) {
  const [list, setList] = useState<ScenarioRef[]>([])
  const [name, setName] = useState('')
  useEffect(() => {
    let live = true
    listScenarios().then((l) => live && setList(l), () => {})
    return () => { live = false }
  }, [])
  return (
    <Section title="Saved scenarios">
      <div className="row end">
        <Field label="Scenario name" hint="The whole chain state, kept across restarts."><Input value={name} onValue={setName} placeholder="name" /></Field>
      </div>
      <div className="row">
        <Button disabled={!name.trim()} onClick={act(async () => { setList(await saveScenario(name)); setName(''); toast('info', 'Scenario saved') })}>Save chain state</Button>
      </div>
      {list.map((s) => (
        <div className="node-item" key={s.key} data-testid="scenario">
          <span className="ellipsis" title={dateTime(s.at)}>{s.name} <span className="muted">block {int(s.block)}</span></span>
          <span className="row node-item-actions">
            <Button small onClick={act(async () => { await loadScenario(s); toast('info', `Loaded “${s.name}”`) })}>Load</Button>
            <Button small kind="ghost" icon="cross" aria-label={`Delete scenario ${s.name}`} onClick={async () => setList(await deleteScenario(s))} />
          </span>
        </div>
      ))}
    </Section>
  )
}
