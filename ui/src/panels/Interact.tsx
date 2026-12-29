import { useEffect, useState } from 'react'
import { isAddress, toHex, type Abi, type AbiFunction, type Hex } from 'viem'
import { AccountSelect, Button, Check, cx, Empty, ErrorBox, Field, Hash, Input, Section, Tabs, Toolbar } from '../components/ui'
import { deploy, rpc } from '../lib/chain'
import { eth, short } from '../lib/format'
import { call } from '../backend'
import { get, LAB, labelAddress, openPanel, set, shared, useChainState, useStore } from '../store'
import type { Contract, RpcReceipt } from '../types'
import { CalldataTools } from './interact-calldata'
import { failure, ParamInputs, parseAll, parseValue, ValueField, type Failure } from './interact-form'
import { FunctionCard, Receipt } from './interact-functions'
import './Interact.css'

const deployable = (c: Contract) => /^0x[0-9a-f]+$/i.test(c.bytecode)

export default function Interact() {
  const project = useStore((s) => s.contracts)
  const selected = useStore((s) => s.selectedContract)
  const running = useStore((s) => s.node.running)
  const url = useStore((s) => s.node.url)
  const accounts = useStore((s) => s.accounts)
  const labels = useStore((s) => s.labels)
  const [tab, setTab] = useState<'contract' | 'calldata'>('contract')
  const [tests, setTests] = useState(false)
  const [lab, setLab] = useState<string | null>(null)
  const [account, setAccount] = useState('')
  const [instance, setInstance] = useState('')

  const contract =
    (lab === selected ? LAB.find((c) => c.name === lab) : undefined) ??
    project.find((c) => c.name === selected) ??
    LAB.find((c) => c.name === selected) ??
    project.find((c) => !c.test && deployable(c)) ??
    LAB[0]
  const isLab = !!contract.lab
  const from = (accounts.includes(account as Hex) ? account : accounts[0]) as Hex | undefined

  const instances = Object.entries(labels).flatMap(([address, l]) => {
    const c = shared.of(l)
    return c ? [{ address: address as Hex, name: l.name, contract: c }] : []
  })
  const own = instances.filter((i) => i.contract === contract)
  const active = own.find((i) => i.address === instance) ?? own.at(-1)

  const choose = (value: string) => {
    const name = value.slice(2)
    setLab(value.startsWith('l:') ? name : null)
    set({ selectedContract: name })
  }
  const listed = project.filter((c) => !c.test || tests || c === contract).sort((a, b) => a.name.localeCompare(b.name))
  const picker = (
    <Field label="Contract">
      <select className="input" value={`${isLab ? 'l' : 'p'}:${contract.name}`} onChange={(e) => choose(e.target.value)}>
        {listed.length > 0 && <optgroup label="Project">{listed.map((c) => <option key={`${c.source}:${c.name}`} value={`p:${c.name}`}>{c.name}{c.kind && c.kind !== 'contract' ? ` (${c.kind})` : ''}</option>)}</optgroup>}
        <optgroup label="Built-in labs">{LAB.map((c) => <option key={c.name} value={`l:${c.name}`}>{c.name}</option>)}</optgroup>
      </select>
    </Field>
  )

  return (
    <div className="fill interact">
      <Tabs value={tab} onValue={setTab} tabs={[{ id: 'contract', label: 'Contract' }, { id: 'calldata', label: 'Calldata' }]} />
      <Toolbar>
        <div className="interact-pickers">
          {picker}
          {tab === 'contract' && from && <AccountSelect value={from} onValue={setAccount} />}
        </div>
        {project.some((c) => c.test) && <Check checked={tests} onValue={setTests}>Show tests and scripts</Check>}
      </Toolbar>
      <div className="grow" hidden={tab !== 'contract'}>
        {!running ? (
          <div className="pad">
            <div className="note row"><span>Deploying and calling needs a node.</span><Button small kind="primary" icon="play" onClick={() => call('anvil.start', {})}>Start Anvil</Button></div>
            <AbiList contract={contract} />
          </div>
        ) : !from ? (
          <Empty icon="node" title="No unlocked accounts"><p>This endpoint exposes no accounts to send from. Use a local Anvil node.</p><Button onClick={() => openPanel('node')}>Open Node panel</Button></Empty>
        ) : (
          <div className="pad">
            <DeployForm key={`${isLab}:${contract.name}`} contract={contract} from={from} onDeployed={setInstance} />
            <Instances contract={contract} instances={instances} active={active?.address} onPick={(i) => { setInstance(i.address); setLab(i.contract.lab ? i.contract.name : null); set({ selectedContract: i.contract.name }) }} onAttached={setInstance} />
            {active && <Functions key={`${url}:${active.address}`} contract={contract} address={active.address} from={from} />}
          </div>
        )}
      </div>
      <div className="grow" hidden={tab !== 'calldata'}><CalldataTools contract={contract} /></div>
    </div>
  )
}

function AbiList({ contract }: { contract: Contract }) {
  const fns = (contract.abi as readonly AbiFunction[]).filter((i) => i.type === 'function')
  return (
    <Section title={`${contract.name} functions`}>
      {fns.length ? <ul className="interact-abi">{fns.map((f, i) => <li key={i} className="mono"><b>{f.name}</b>({f.inputs.map((p) => p.type).join(', ')}) <span className="muted">{f.stateMutability}</span></li>)}</ul> : <span className="muted">No external functions.</span>}
    </Section>
  )
}

function DeployForm({ contract, from, onDeployed }: { contract: Contract; from: Hex; onDeployed: (a: string) => void }) {
  const ctor = (contract.abi as Abi).find((i) => i.type === 'constructor')
  const inputs = ctor?.inputs ?? []
  const [values, setValues] = useState<string[]>([])
  const [value, setValue] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [result, setResult] = useState<{ receipt?: RpcReceipt; error?: Failure } | null>(null)

  if (!deployable(contract)) {
    return <Section title="Deploy"><span className="muted">{contract.name} has no deployable bytecode (abstract, interface, or unlinked libraries). You can still attach to an address below.</span></Section>
  }
  const run = async () => {
    setSubmitted(true)
    const parsed = parseAll(inputs, values)
    const { wei, error } = parseValue(value)
    if (!parsed.ok || error) return
    setResult(null)
    try {
      const d = await deploy(contract, parsed.args, from, { value: wei })
      onDeployed(d.address.toLowerCase())
      setResult({ receipt: d.receipt })
    } catch (e) {
      setResult({ error: failure(e, contract) })
    }
  }
  return (
    <Section title="Deploy">
      <ParamInputs inputs={inputs} values={values} onValues={setValues} submitted={submitted} onSubmit={() => void run()} />
      {ctor?.stateMutability === 'payable' && <ValueField value={value} onValue={setValue} />}
      <div className="row"><Button kind="primary" icon="play" onClick={run}>Deploy {contract.name}</Button></div>
      {result?.error && <ErrorBox error={result.error.message} />}
      {result?.receipt && <Receipt receipt={result.receipt} contract={contract} />}
    </Section>
  )
}

type Instance = { address: Hex; name: string; contract: Contract }

function Instances({ contract, instances, active, onPick, onAttached }: { contract: Contract; instances: Instance[]; active?: Hex; onPick: (i: Instance) => void; onAttached: (a: string) => void }) {
  const [address, setAddress] = useState('')
  const [error, setError] = useState('')
  const attach = async () => {
    const a = address.trim()
    if (!isAddress(a, { strict: false })) return setError('Enter a 20-byte address starting with 0x.')
    const url = get().node.url
    const code = await rpc<Hex>('eth_getCode', a, 'latest')
    if (get().node.url !== url) return
    if (code === '0x') return setError('No code at that address on this node. Deploy first, or check the address.')
    labelAddress(a, contract.name, contract, true)
    onAttached(a.toLowerCase())
    setAddress('')
    setError('')
  }
  return (
    <Section title="Deployed instances">
      {instances.length ? (
        <ul className="list interact-instances">
          {instances.map((i) => (
            <li key={i.address} className={cx(i.address === active && 'on')}>
              <button type="button" aria-pressed={i.address === active} title={i.address} onClick={() => onPick(i)}>
                <b>{i.name}</b>{i.contract.lab && <span className="muted">lab</span>}<span className="mono muted">{short(i.address, 6)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : <span className="muted">None on this node yet.</span>}
      <Field label={`Attach ${contract.name} at address`} error={error}>
        <div className="interact-attach">
          <Input mono value={address} placeholder="0x…" onValue={(v) => { setAddress(v); setError('') }} />
          <Button onClick={attach} disabled={!address.trim()}>Attach</Button>
        </div>
      </Field>
    </Section>
  )
}

function Functions({ contract, address, from }: { contract: Contract; address: Hex; from: Hex }) {
  const chain = useChainState()
  const [state, setState] = useState<{ balance: bigint; code: boolean } | null>(null)
  useEffect(() => {
    let live = true
    Promise.all([rpc<Hex>('eth_getBalance', address, 'latest'), rpc<Hex>('eth_getCode', address, 'latest')])
      .then(([b, c]) => live && setState({ balance: BigInt(b), code: c !== '0x' }))
      .catch(() => live && setState(null))
    return () => void (live = false)
  }, [address, chain])
  const fns = (contract.abi as readonly AbiFunction[]).filter((i) => i.type === 'function')
  const isRead = (f: AbiFunction) => f.stateMutability === 'view' || f.stateMutability === 'pure'
  const group = (title: string, list: AbiFunction[]) =>
    list.length > 0 && (
      <Section title={title}>
        <ul className="interact-fns">{list.map((f) => <FunctionCard key={`${f.name}(${f.inputs.map((p) => p.type)})`} fn={f} contract={contract} address={address} from={from} />)}</ul>
      </Section>
    )
  return (
    <>
      <Section title={contract.name}>
        <div className="row"><Hash value={address} full label={false} />{state && <span className="muted" title={toHex(state.balance)}>Balance {eth(state.balance)}</span>}</div>
        {state && !state.code && <ErrorBox error="There is no code at this address any more (the chain was reverted or reset). Deploy again." />}
      </Section>
      {group('Read', fns.filter(isRead))}
      {group('Write', fns.filter((f) => !isRead(f)))}
    </>
  )
}
