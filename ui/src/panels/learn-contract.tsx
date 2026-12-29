import { useState, type ReactNode } from 'react'
import { encodeFunctionData, decodeFunctionResult, toHex, type Abi, type AbiFunction, type Hex } from 'viem'
import { BackendError } from '../backend'
import { Code } from '../components/Code'
import { Graph, type GEdge, type GNode } from '../components/Graph'
import { Badge, Button, Field, Hash, Input, KV, Section, Tabs } from '../components/ui'
import { decodeLog, decodeRevert, formatValue, parseAmount, parseArg } from '../lib/abi'
import { nameOf } from '../lib/names'
import { callTree, deploy, rpc, send } from '../lib/chain'
import { arraySlot, mappingSlot } from '../lib/storage'
import { eth, int, short, wad } from '../lib/format'
import { get, labContract, labDeclaration, openTx, shared, useStore } from '../store'
import type { CallFrame, Contract } from '../types'
import { resolveRefs, useRun } from './learn-common'
import type { Action, Call, Watch, WidgetProps } from './learn-types'

type Deployed = Record<string, { address: Hex; contract: Contract }>
interface Value { raw: string; shown: string }
interface Outcome {
  call: string
  ok: boolean
  reason?: string
  returned?: string
  gas: number
  hash: Hex
  events: string[]
  tree: CallFrame
}

/** Built-in lessons are written for the built-in contracts, even if the open project reuses a name. */
const find = (name: string) => {
  const c = labContract(name) ?? shared.find(name)
  if (!c) throw new Error(`No contract named ${name} in the labs or the open project. Build the project that defines it.`)
  return c
}
const at = (d: Deployed, name: string) => d[name] ?? (() => { throw new Error(`"${name}" is not deployed by this lesson's setup`) })()
const account = (i = 0) => resolveRefs(`$account${i}`) as Hex
const addresses = (d: Deployed) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.address]))

function request(d: Deployed, on: string, fn: string, texts: string[] = []) {
  const target = at(d, on)
  const item = (target.contract.abi as Abi).find((i): i is AbiFunction => i.type === 'function' && i.name === fn)
  if (!item) throw new Error(`${target.contract.name} has no function ${fn}`)
  if (texts.length !== item.inputs.length) throw new Error(`${fn} takes ${item.inputs.length} argument(s)`)
  const args = item.inputs.map((p, i) => parseArg(p, resolveRefs(texts[i], addresses(d))))
  return { target, item, data: encodeFunctionData({ abi: [item], functionName: fn, args }) }
}

async function setup(actions: Action[]): Promise<Deployed> {
  const d: Deployed = {}
  for (const a of actions) {
    const value = a.value ? parseAmount(a.value) : undefined
    if (a.deploy) {
      const c = find(a.deploy)
      const inputs = (c.abi as Abi).find((i) => i.type === 'constructor')
      const args = (inputs?.type === 'constructor' ? inputs.inputs : []).map((p, i) => parseArg(p, resolveRefs(a.args?.[i] ?? '', addresses(d))))
      const r = await deploy(c, args, account(a.from), { value, label: a.as })
      d[a.as!] = { address: r.address, contract: c }
    } else {
      const data = a.fn ? request(d, a.on!, a.fn, a.args).data : undefined
      await send({ from: account(a.from), to: at(d, a.on!).address, data, value: value === undefined ? undefined : toHex(value) }, { contract: at(d, a.on!).contract })
    }
  }
  return d
}

async function read(d: Deployed, w: Watch): Promise<Value> {
  const { address } = at(d, w.on)
  if (w.balance) {
    const v = BigInt(await rpc<Hex>('eth_getBalance', address, 'latest'))
    return { raw: String(v), shown: eth(v) }
  }
  if (w.view) {
    const { item, data } = request(d, w.on, w.view, w.args)
    const out = await rpc<Hex>('eth_call', { to: address, data }, 'latest')
    const v = decodeFunctionResult({ abi: [item], functionName: item.name, data: out }) as unknown
    const raw = typeof v === 'string' ? v : formatValue(v)
    if (w.unit === 'wad' && typeof v === 'bigint') return { raw, shown: v >= 2n ** 200n ? 'unlimited' : wad(v, 4) }
    const label = typeof v === 'string' && v.startsWith('0x') ? nameOf(get().labels, v) : undefined
    return { raw, shown: label ? `${label} (${short(v as string)})` : raw }
  }
  const resolve = (s: string) => resolveRefs(s, addresses(d))
  let slot = w.slot === undefined ? 0n : BigInt(w.slot)
  if (w.mapping) slot = BigInt(mappingSlot(resolve(w.mapping.key), resolve(w.mapping.key).length === 42 ? 'address' : 'uint256', BigInt(w.mapping.slot)))
  if (w.array) slot = arraySlot(BigInt(w.array.slot), BigInt(w.array.index), 32).slot
  const word = await rpc<Hex>('eth_getStorageAt', address, toHex(slot), 'latest')
  return { raw: word, shown: word }
}
const readAll = (d: Deployed, watch: Watch[]) => Promise.all(watch.map((w) => read(d, w)))

function graph(tree: CallFrame): { nodes: GNode[]; edges: GEdge[] } {
  const labels = get().labels
  const name = (a: string) => nameOf(labels, a) ?? short(a)
  const nodes = new Map<string, GNode>()
  // One edge per pair of accounts: an edge drawn back the other way would hide under the first.
  const edges = new Map<string, { from: string; to: string; forward: Map<string, number>; back: Map<string, number> }>()
  const node = (a: string) => nodes.has(a) || nodes.set(a, { id: a, title: name(a), kind: labels[a.toLowerCase()]?.contract ?? 'account', tone: labels[a.toLowerCase()]?.contract ? 'blue' : 'muted', width: 150 })
  const walk = (f: CallFrame) => {
    const to = f.to ?? 'new'
    node(f.from)
    node(to)
    const reverse = edges.get(`${to}>${f.from}`)
    const key = `${f.from}>${to}`
    const e = reverse ?? edges.get(key) ?? { from: f.from, to, forward: new Map<string, number>(), back: new Map<string, number>() }
    if (!reverse) edges.set(key, e)
    const counts = reverse ? e.back : e.forward
    counts.set(f.type, (counts.get(f.type) ?? 0) + 1)
    f.calls?.forEach(walk)
  }
  walk(tree)
  const describe = (m: Map<string, number>) => [...m].map(([type, n]) => (n > 1 ? `${type} ×${n}` : type)).join(', ')
  return {
    nodes: [...nodes.values()],
    edges: [...edges.values()].map((e) => ({ from: e.from, to: e.to, label: e.back.size ? `${describe(e.forward)}; back: ${describe(e.back)}` : describe(e.forward), tone: e.forward.has('DELEGATECALL') ? 'accent' : 'blue' })),
  }
}

export function ContractLab({ widget, onResult }: WidgetProps<'contract'>) {
  const watch = widget.watch ?? []
  const [deployed, setDeployed] = useState<Deployed>()
  const [before, setBefore] = useState<Value[]>()
  const [now, setNow] = useState<Value[]>([])
  const [outcome, setOutcome] = useState<Outcome>()
  const [args, setArgs] = useState(() => widget.calls.map((c) => c.args ?? []))
  const names = [...new Set(widget.setup.flatMap((a) => (a.deploy ? [a.deploy] : [])))]
  const [shownName, setShown] = useState(names[names.length - 1])
  useStore((s) => s.contracts)
  const shown = labContract(shownName) ?? shared.find(shownName)
  const { busy, run, box } = useRun()

  const results = (values: Value[], o?: Outcome) => ({
    ...Object.fromEntries(watch.map((w, i) => [w.label, values[i].raw])),
    ...(o && { gas: String(o.gas), status: o.ok ? 'success' : 'revert', return: o.returned ?? '' }),
  })

  const reset = () => run(async () => {
    const d = await setup(widget.setup)
    const values = await readAll(d, watch)
    setDeployed(d)
    setNow(values)
    setBefore(undefined)
    setOutcome(undefined)
  })

  const invoke = (c: Call, i: number) => run(async () => {
    const d = deployed!
    const { target, item, data } = request(d, c.on, c.fn, args[i])
    if ((await rpc<Hex>('eth_getCode', target.address, 'latest')) === '0x') throw new Error('The node no longer has these contracts. Deploy again.')
    const tx = { from: account(c.from), to: target.address, data, value: c.value ? toHex(parseAmount(c.value)) : undefined }
    const previous = await readAll(d, watch)
    let reason: string | undefined
    let returned: string | undefined
    try {
      const out = await rpc<Hex>('eth_call', tx, 'latest')
      if (item.outputs.length) returned = formatValue(decodeFunctionResult({ abi: [item], functionName: item.name, data: out }))
    } catch (e) {
      if (!(e instanceof BackendError) || e.kind !== 'rpc') throw e
      reason = decodeRevert(e.data as Hex | undefined, [target.contract, ...shared.known()]) ?? e.message
    }
    const receipt = await send(tx, { force: true, contract: target.contract })
    const ok = receipt.status === '0x1'
    const events = receipt.logs.map((l) => {
      const owner = Object.values(d).find((x) => x.address.toLowerCase() === l.address.toLowerCase())
      const e = decodeLog(l, owner ? [owner.contract] : shared.known())
      return e ? `${nameOf(get().labels, l.address) ?? short(l.address)}.${e.name}(${e.args.map((a) => `${a.name}: ${nameOf(get().labels, a.value) ?? a.value}`).join(', ')})` : `unknown event ${short(l.topics[0])}`
    })
    const next: Outcome = { call: c.title, ok, reason: ok ? undefined : reason, returned, gas: Number(receipt.gasUsed), hash: receipt.transactionHash, events, tree: await callTree(receipt.transactionHash) }
    const values = await readAll(d, watch)
    setBefore(previous)
    setNow(values)
    setOutcome(next)
    const extra: Record<string, string> = {}
    const [x, y] = [watch.findIndex((w) => w.view === 'reserve0'), watch.findIndex((w) => w.view === 'reserve1')]
    if (x >= 0 && y >= 0) {
      const [k0, k1] = [BigInt(previous[x].raw) * BigInt(previous[y].raw), BigInt(values[x].raw) * BigInt(values[y].raw)]
      extra['k change'] = k1 > k0 ? 'grows' : k1 < k0 ? 'shrinks' : 'same'
    }
    onResult({ ...results(values, next), ...extra })
  })

  const diagram = outcome && graph(outcome.tree)
  const source = shown && labDeclaration(shown)
  return (
    <div className="stack">
      {source && (
        <div>
          {names.length > 1 && <Tabs value={shownName} onValue={setShown} tabs={names.map((n) => ({ id: n, label: n }))} />}
          <div className="learn-code"><Code source={source} /></div>
        </div>
      )}
      <div className="row">
        <Button kind={deployed ? undefined : 'primary'} icon={deployed ? 'refresh' : 'play'} disabled={busy} onClick={reset}>{busy && !deployed ? 'Deploying…' : deployed ? 'Redeploy' : 'Deploy'}</Button>
        {deployed ? Object.entries(deployed).map(([n, d]) => <span key={n}><Hash value={d.address} /></span>) : <span className="muted">Sends real transactions to Anvil.</span>}
      </div>
      {box}
      {deployed && widget.calls.map((c, i) => {
        const fn = (deployed[c.on]?.contract.abi as Abi | undefined)?.find((x): x is AbiFunction => x.type === 'function' && x.name === c.fn)
        return (
          <div key={i} className="row end learn-call">
            <Button kind="primary" small icon="play" disabled={busy} onClick={() => invoke(c, i)}>{c.title}</Button>
            {args[i].map((v, j) => (
              <Field key={j} label={fn?.inputs[j]?.name || `arg${j}`}>
                <Input mono value={v} onValue={(x) => setArgs(args.map((a, n) => (n === i ? a.map((y, m) => (m === j ? x : y)) : a)))} />
              </Field>
            ))}
            <span className="muted">{c.on}.{c.fn}{c.value ? ` with ${c.value}` : ''}{c.from ? `, from account ${c.from}` : ''}</span>
          </div>
        )
      })}
      {outcome && (
        <Section title={`Result of ${outcome.call}`} actions={<Button small icon="eye" onClick={() => openTx(outcome.hash)}>Open transaction</Button>}>
          <KV rows={[
            ['Status', <Badge tone={outcome.ok ? 'good' : 'critical'}>{outcome.ok ? 'Success' : 'Reverted'}</Badge>],
            ...(outcome.reason ? [['Revert reason', <span className="bad">{outcome.reason}</span>] as [string, ReactNode]] : []),
            ...(outcome.ok && outcome.returned !== undefined ? [['Returned', <code className="learn-wrap">{outcome.returned}</code>] as [string, ReactNode]] : []),
            ['Gas used', int(outcome.gas)],
            ['Events', outcome.events.length ? <div>{outcome.events.map((e, i) => <div key={i} className="mono learn-wrap">{e}</div>)}</div> : <span className="muted">none</span>],
          ]} />
        </Section>
      )}
      {deployed && watch.length > 0 && (
        <table className="table learn-state">
          <thead><tr><th>State</th>{before && <th>Before</th>}<th>{before ? 'After' : 'Now'}</th></tr></thead>
          <tbody>
            {watch.map((w, i) => (
              <tr key={w.label}>
                <td>{w.label}</td>
                {before && <td className="mono learn-wrap muted">{before[i]?.shown}</td>}
                <td className="mono learn-wrap">{now[i]?.shown}{before && before[i]?.raw !== now[i]?.raw && <Badge tone="info">changed</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {diagram && <div className="learn-graph" aria-label="Calls made by the transaction"><Graph key={outcome.hash} direction="TB" nodes={diagram.nodes} edges={diagram.edges} /></div>}
    </div>
  )
}
