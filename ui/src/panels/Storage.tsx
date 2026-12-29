import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Hex } from 'viem'
import { Button, Empty, ErrorBox, Field, Hash, Input, KV, Note, Select, Slider, Toolbar } from '../components/ui'
import { behind, deploy, ensureNode, identify, rpc } from '../lib/chain'
import { pad32 } from '../lib/evm'
import { errText, int, short } from '../lib/format'
import { nameOf } from '../lib/names'
import { delegates } from '../lib/proxy'
import { labContract, LAB, shared, toast, useChainState, useStore } from '../store'
import type { Contract } from '../types'
import { SlotBars, type Words } from './sto-bars'
import { ArrayItems, LongBytes, MappingLookup, useWords, type Reader } from './sto-dynamic'
import { declared, decoded, rawOf, slotHex, type Cell } from './sto-model'
import './Storage.css'

const hasState = (c?: Contract) => !!c?.storageLayout?.storage.length

/** Set where an address is a proxy: whose layout, by where the proxy points. */
interface Behind { address: Hex; contract?: Contract }
async function lookBehind(proxy: Hex, block: Hex | 'latest' = 'latest'): Promise<Behind | undefined> {
  const address = await behind(proxy, block)
  return address && { address, contract: await identify(address) }
}

/** The proxies among the labelled contracts, by address. */
function useProxies(): Record<string, Behind> {
  const labels = useStore((s) => s.labels)
  const running = useStore((s) => s.node.running)
  const chain = useChainState()
  const [found, setFound] = useState<Record<string, Behind>>({})
  // Only code that can run other code on its own storage is asked about.
  const able = running ? Object.keys(labels).filter((a) => delegates(shared.of(labels[a])?.deployedBytecode)).join() : ''
  useEffect(() => {
    let live = true
    void Promise.all((able ? able.split(',') : []).map(async (a) => [a, await lookBehind(a as Hex).catch(() => undefined)] as const))
      .then((all) => live && setFound(Object.fromEntries(all.filter((x): x is [string, Behind] => !!x[1]))))
    return () => void (live = false)
  }, [able, chain])
  return found
}

export default function Storage() {
  const labels = useStore((s) => s.labels)
  const project = useStore((s) => s.contracts)
  const selectedContract = useStore((s) => s.selectedContract)
  const running = useStore((s) => s.node.running)
  const contracts = useMemo(() => [...project, ...LAB].filter(hasState), [project])
  const proxies = useProxies()
  const deployed = useMemo(
    () => Object.entries(labels).flatMap(([address, l]) => {
      const contract = running ? shared.of(l) : undefined
      const own = { key: address, address: address as Hex, contract: contract!, label: `${l.name} ${short(address)}`, proxy: false }
      const logic = running ? proxies[address]?.contract : undefined
      return [
        // A name the user has set may already say what stands behind the proxy.
        ...(hasState(contract) && contract !== logic ? [own] : []),
        ...(hasState(logic) ? [{ ...own, key: `${address}:proxy`, contract: logic!, label: contract === logic ? own.label : `${own.label} as ${logic!.name}`, proxy: true }] : []),
      ]
    }),
    [labels, contracts, running, proxies],
  )
  const options = useMemo(() => [...deployed, ...contracts.map((contract) => ({ key: `layout:${contract.lab ? 'lab' : 'project'}:${contract.name}`, address: undefined as Hex | undefined, contract, proxy: false, label: `${contract.name}${contract.lab ? ' (lab)' : ''}: layout only` }))], [deployed, contracts])
  const [key, setKey] = useState<string>()
  const preferred = [...deployed].reverse().find((d) => d.contract.name === selectedContract) ?? deployed.at(-1)
  const chosen = options.find((o) => o.key === key) ?? preferred ?? options.find((o) => o.contract.name === (selectedContract ?? 'Layout')) ?? options[0]

  const deploySample = async () => {
    await ensureNode()
    const d = await deploy(labContract('Layout'))
    setKey(d.address.toLowerCase())
  }
  return (
    <div className="sto fill">
      <Toolbar>
        <div className="sto-pick"><Select aria-label="Contract" value={chosen.key} onValue={setKey} options={options.map((o) => ({ value: o.key, label: o.label }))} /></div>
        {chosen.address && <Hash value={chosen.address} label={false} />}
        <span className="spacer" />
        <Button small kind={deployed.length ? undefined : 'primary'} icon="plus" onClick={deploySample}>Deploy Layout sample</Button>
      </Toolbar>
      <div className="grow">
        <Inspector key={chosen.key} contract={chosen.contract} address={chosen.address} proxy={chosen.proxy} />
      </div>
    </div>
  )
}

function Inspector({ contract: latest, address, proxy }: { contract: Contract; address?: Hex; proxy: boolean }) {
  const head = useStore((s) => (s.head ? Number(s.head.number) : 0))
  const chain = useChainState()
  const managed = useStore((s) => s.node.managed)
  const labels = useStore((s) => s.labels)
  const name = useCallback((a: string) => nameOf(labels, a), [labels])
  const [at, setAt] = useState<number>()
  const [selected, setSelected] = useState<Cell>()
  const block = at === undefined || at >= head ? 'latest' : (`0x${at.toString(16)}` as const)

  // What stands behind a proxy changes with an upgrade, so an earlier block may need another layout.
  const [then, setThen] = useState<Behind & { block: string }>()
  useEffect(() => {
    if (!proxy || !address) return
    let live = true
    lookBehind(address, block).then((b) => live && setThen(b && { ...b, block }), () => {})
    return () => void (live = false)
  }, [proxy, address, block, chain])
  const contract = proxy && then && hasState(then.contract) ? then.contract! : latest
  const layout = contract.storageLayout!
  useEffect(() => setSelected(undefined), [layout])

  const read: Reader = useMemo(
    () => address && (async (slots: bigint[]) => {
      const all = await Promise.all(slots.map((s) => rpc<Hex>('eth_getStorageAt', address, slotHex(s), block)))
      return Object.fromEntries(slots.map((s, i) => [slotHex(s), pad32(all[i])])) as Words
    }),
    // A historic block never changes; the latest one can.
    [address, block, block === 'latest' ? chain : ''],
  )
  const cells = useMemo(() => declared(layout), [layout])
  const { words, previous, error } = useWords(read, cells)

  const [hasCode, setHasCode] = useState(true)
  useEffect(() => {
    if (!address) return
    let live = true
    rpc<Hex>('eth_getCode', address, block).then((c) => live && setHasCode(c !== '0x'), () => {})
    return () => void (live = false)
  }, [address, block, chain])

  const shared = { layout, selected, onSelect: setSelected, name }
  const wordOf = (slot: string) => words?.[slotHex(BigInt(slot))]
  return (
    <div className="sto-page">
      {address && head > 0 && (
        <div className="sto-time">
          <span className="nowrap">{block === 'latest' ? `Latest (block ${int(head)})` : `Block ${int(at!)} of ${int(head)}`}</span>
          <Slider aria-label="Block to read at" min={0} max={head} value={at ?? head} onValue={(v) => setAt(v >= head ? undefined : v)} />
          <Button small disabled={block === 'latest'} onClick={() => setAt(undefined)}>Latest</Button>
        </div>
      )}
      {!address && <Note>Layout from the compiler, with no values: this contract is not deployed on the current node. Pick a deployed instance above, or deploy it from the Contracts panel.</Note>}
      {!hasCode && <Note tone="warning">No code at this address {block === 'latest' ? 'on the current chain' : `at block ${at}`}: the contract was not deployed yet, so every slot reads zero.</Note>}
      {proxy && then && (hasState(then.contract)
        ? <Note>A proxy: its storage is worked on by the code of {then.contract!.name} at <Hash value={then.address} label={false} />{then.block === 'latest' ? '' : `, to which it pointed at block ${int(then.block)}`}. That layout names the variables below.</Note>
        : <Note tone="warning">{then.block === 'latest' ? 'The proxy points' : `At block ${int(then.block)} the proxy pointed`} to <Hash value={then.address} />, whose variables are not known here. The names below are those of {latest.name} and may be wrong.</Note>)}
      {error && <ErrorBox error={`Could not read storage: ${error}`} />}
      <div className="sto-main">
        <section className="section">
          <header><h3>Declared variables</h3><span className="muted">byte 31 ← → byte 0</span></header>
          <SlotBars {...shared} cells={cells} words={words} previous={previous} />
        </section>
        <aside className="sto-detail">
          {selected ? <Detail cell={selected} address={address} read={read} name={name} writable={managed && block === 'latest'} />
            : <Empty title="Select a variable">Its slot, raw bytes and location rule appear here.</Empty>}
        </aside>
      </div>
      <MappingLookup {...shared} read={read} />
      {layout.storage.map((v) => {
        const t = layout.types![v.type]
        const word = wordOf(v.slot)
        if (!word) return null
        if (t.encoding === 'dynamic_array') return <ArrayItems key={v.label} {...shared} read={read} label={v.label} typeId={v.type} slot={BigInt(v.slot)} length={BigInt(word)} />
        if (t.encoding === 'bytes' && BigInt(word) & 1n) return <LongBytes key={v.label} read={read} label={v.label} slot={BigInt(v.slot)} word={word} text={t.label === 'string'} />
        return null
      })}
    </div>
  )
}

function Detail({ cell, address, read, name, writable }: { cell: Cell; address?: Hex; read: Reader; name: (a: string) => string | undefined; writable: boolean }) {
  const { words } = useWords(read, [cell])
  const word = words?.[slotHex(cell.slot)]
  const [draft, setDraft] = useState<string>()
  const [error, setError] = useState<string>()
  useEffect(() => { setDraft(undefined); setError(undefined) }, [cell.slot])
  const value = draft ?? word ?? ''
  const write = async () => {
    setError(undefined)
    try {
      if (!/^0x[0-9a-f]{1,64}$/i.test(value.trim())) throw new Error('Enter up to 32 bytes of 0x-prefixed hex')
      await rpc('anvil_setStorageAt', address, slotHex(cell.slot), pad32(value.trim()))
      setDraft(undefined)
      toast('info', `Wrote slot ${cell.slot < 100_000n ? cell.slot : 'at hash'} directly, bypassing contract code`)
    } catch (e) {
      setError(errText(e))
    }
  }
  return (
    <div className="stack">
      <h3 className="mono sto-wrap">{cell.label}</h3>
      <KV rows={[
        ['Type', cell.type.label],
        ['Slot', <code className="mono sto-wrap">{cell.slot < 100_000n ? `${cell.slot} = ${slotHex(cell.slot)}` : slotHex(cell.slot)}</code>],
        ['Offset', `${cell.offset} bytes from the right`],
        ['Size', `${cell.bytes} byte${cell.bytes > 1 ? 's' : ''}`],
        ...(word ? [
          ['Raw word', <code className="mono sto-wrap sto-word">{word.slice(2, 66 - (cell.offset + cell.bytes) * 2)}<mark>{rawOf(word, cell).slice(2)}</mark>{word.slice(66 - cell.offset * 2)}</code>],
          ['Decoded', <code className="mono sto-wrap">{decoded(word, cell, name)}</code>],
        ] as [string, React.ReactNode][] : []),
        ['Location', cell.how],
      ]} />
      {address && word && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void write() }}>
          <Field label="Set value: raw 32-byte word for the whole slot" hint={writable ? 'Overwrites every variable packed into this slot.' : 'Only on the local Anvil node, at the latest block.'}>
            <Input mono value={value} onValue={setDraft} disabled={!writable} />
          </Field>
          {error && <ErrorBox error={error} />}
          <div className="row"><Button disabled={!writable} onClick={write}>Write slot</Button></div>
        </form>
      )}
    </div>
  )
}
