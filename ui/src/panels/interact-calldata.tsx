import { useMemo, useState } from 'react'
import { encodeFunctionData, isHex, toEventSelector, toFunctionSelector, toFunctionSignature, type Abi, type AbiEvent, type AbiFunction, type AbiParameter, type Hex } from 'viem'
import { Button, ErrorBox, Field, KV, Section, Select, Tabs } from '../components/ui'
import { decodeCall, decodeLog, decodeRevert, type Decoded } from '../lib/abi'
import { errText } from '../lib/format'
import { shared } from '../store'
import type { Contract } from '../types'
import { ParamInputs, parseAll } from './interact-form'
import { regions, type Region } from './interact-layout'

export function CalldataTools({ contract }: { contract?: Contract }) {
  const [mode, setMode] = useState<'decode' | 'encode'>('decode')
  return (
    <>
      <Tabs value={mode} onValue={setMode} tabs={[{ id: 'decode', label: 'Decode' }, { id: 'encode', label: 'Encode' }]} />
      {/* Both stay mounted so switching keeps what was typed. */}
      <div className="pad" hidden={mode !== 'decode'}><Decode contract={contract} /></div>
      <div className="pad" hidden={mode !== 'encode'}>{contract && <Encode key={contract.name} contract={contract} />}</div>
    </>
  )
}

type AbiError = Extract<Abi[number], { type: 'error' }>
type Source = 'call' | 'revert' | 'log'
const BUILTIN: AbiError[] = [
  { type: 'error', name: 'Error', inputs: [{ type: 'string', name: 'message' }] },
  { type: 'error', name: 'Panic', inputs: [{ type: 'uint256', name: 'code' }] },
]

function analyse(source: Source, data: string, topics: string, contract?: Contract): { decoded?: Decoded; reason?: string; words: Region[]; signature?: string; error?: string } {
  const hex = (data.replace(/\s/g, '') || '0x') as Hex
  if (!isHex(hex) || hex.length % 2) return { words: [], error: 'Data must be 0x-prefixed hex with an even number of digits.' }
  const cs = contract ? [contract, ...shared.known()] : shared.known()
  const items = cs.flatMap((c) => c.abi as readonly (AbiFunction | AbiEvent | AbiError)[])
  if (source === 'log') {
    const list = topics.split(/[\s,"[\]]+/).filter(Boolean) as Hex[]
    if (list.some((t) => !/^0x[0-9a-f]{64}$/i.test(t))) return { words: [], error: 'Each topic must be 32 bytes of 0x-prefixed hex.' }
    if (!list.length) return { words: regions(hex, undefined, 0), error: 'Add the log topics, one per line. Topic 0 identifies the event.' }
    const decoded = decodeLog({ topics: list, data: hex }, cs)
    const event = items.find((i): i is AbiEvent => i.type === 'event' && !i.anonymous && toEventSelector(i) === list[0].toLowerCase())
    return { decoded, words: regions(hex, event?.inputs.filter((i) => !i.indexed), 0) }
  }
  if (hex.length < 10) return { words: [], error: 'At least a 4-byte selector is needed.' }
  const selector = hex.slice(0, 10).toLowerCase()
  const item = (source === 'call' ? items : [...items, ...BUILTIN]).find(
    (i): i is AbiFunction | AbiError => i.type === (source === 'call' ? 'function' : 'error') && toFunctionSelector(toFunctionSignature(i as unknown as AbiFunction)) === selector,
  )
  return {
    decoded: source === 'call' ? decodeCall(hex, cs) : undefined,
    reason: source === 'revert' ? decodeRevert(hex, cs) : undefined,
    signature: item && toFunctionSignature(item as unknown as AbiFunction),
    words: regions(hex, item?.inputs as AbiParameter[] | undefined, 4),
  }
}

function Decode({ contract }: { contract?: Contract }) {
  const [source, setSource] = useState<Source>('call')
  const [data, setData] = useState('')
  const [topics, setTopics] = useState('')
  const r = useMemo(() => {
    if (!data.trim() && !topics.trim()) return null
    try {
      return analyse(source, data, topics, contract)
    } catch (e) {
      return { words: [], error: errText(e) } as ReturnType<typeof analyse>
    }
  }, [source, data, topics, contract])
  const matched = r?.decoded || r?.reason
  return (
    <>
      <Field label="Kind of data">
        <Select value={source} onValue={(v) => setSource(v as Source)} options={[{ value: 'call', label: 'Calldata' }, { value: 'revert', label: 'Revert data' }, { value: 'log', label: 'Event log' }]} />
      </Field>
      {source === 'log' && (
        <Field label="Topics, one per line"><textarea className="input mono" rows={3} spellCheck={false} value={topics} onChange={(e) => setTopics(e.target.value)} placeholder="0x…" /></Field>
      )}
      <Field label={source === 'log' ? 'Log data' : 'Hex data'}><textarea className="input mono" rows={4} spellCheck={false} value={data} onChange={(e) => setData(e.target.value)} placeholder="0x…" /></Field>
      {r?.error && <ErrorBox error={r.error} />}
      {r && !r.error && (
        <Section title="Decoded">
          {r.reason && <span>Revert reason: <b className="mono">{r.reason}</b></span>}
          {r.decoded && (
            <>
              <span><b>{r.decoded.name}</b> <span className="muted">from {r.decoded.contract}</span></span>
              {r.decoded.args.length > 0 && <KV rows={r.decoded.args.map((a) => [<span title={a.type}>{a.name}</span>, <span className="mono">{a.value}</span>])} />}
            </>
          )}
          {!matched && <span className="muted">No known ABI matches. Build the project that defines it, or decode with cast using the signature.</span>}
          {r.signature && <span className="mono muted">{r.signature}</span>}
        </Section>
      )}
      {r && r.words.length > 0 && <Section title="32-byte words"><Words words={r.words} /></Section>}
    </>
  )
}

function Encode({ contract }: { contract: Contract }) {
  const fns = (contract.abi as readonly (AbiFunction | AbiEvent)[]).filter((i): i is AbiFunction => i.type === 'function')
  const [sig, setSig] = useState('')
  const [values, setValues] = useState<string[]>([])
  const fn = fns.find((f) => toFunctionSignature(f) === sig) ?? fns[0]
  if (!fn) return <span className="muted">{contract.name} has no functions to encode.</span>
  const parsed = parseAll(fn.inputs, values)
  let data: Hex | undefined
  let error: string | undefined
  if (parsed.ok) {
    try {
      data = encodeFunctionData({ abi: [fn], functionName: fn.name, args: parsed.args })
    } catch (e) {
      error = errText(e)
    }
  }
  return (
    <>
      <Field label={`Function of ${contract.name}`}>
        <Select value={toFunctionSignature(fn)} onValue={(v) => { setSig(v); setValues([]) }} options={fns.map((f) => toFunctionSignature(f))} />
      </Field>
      <ParamInputs key={toFunctionSignature(fn)} inputs={fn.inputs} values={values} onValues={setValues} submitted={false} />
      {error && <ErrorBox error={error} />}
      {!data && !error && <span className="muted">Fill in every argument to see the calldata.</span>}
      {data && (
        <>
          <Section title="Calldata" actions={<Button small icon="copy" onClick={() => navigator.clipboard.writeText(data)}>Copy</Button>}>
            <div className="output">{data}</div>
          </Section>
          <Section title="Layout"><Words words={regions(data, fn.inputs, 4)} /></Section>
        </>
      )}
    </>
  )
}

function Words({ words }: { words: Region[] }) {
  return (
    <ol className="interact-words">
      {words.map((w) => (
        <li key={w.at} className={`interact-w-${w.kind}`}>
          <span className="interact-at">{w.at < 0 ? 'sel' : `0x${w.at.toString(16).padStart(2, '0')}`}</span>
          <span className="interact-hex">{w.hex}</span>
          <span className="interact-label">{w.kind !== 'selector' && w.kind !== 'unknown' && <b>{w.kind} </b>}{w.label}</span>
        </li>
      ))}
    </ol>
  )
}
