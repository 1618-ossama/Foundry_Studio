import { useState, type ReactNode } from 'react'
import type { Hex } from 'viem'
import { CallTree } from '../components/CallTree'
import { Button, Check, Empty, Hash, KV, Note, PluginMark, Section } from '../components/ui'
import { decodeCall, decodeLog, decodeOutput, decodeRevert, type Named } from '../lib/abi'
import { eth, int } from '../lib/format'
import { candidates } from '../plugins/registry'
import { useStore } from '../store'
import type { CallFrame } from '../types'
import type { TxData } from './tx-data'

export function TraceMissing({ error }: { error?: string }) {
  return (
    <Note tone="warning">
      This node did not return a trace, so calls, state changes and revert reasons are unavailable. Connect to a local Anvil (it can fork this chain) or a node with the <code className="mono">debug</code> namespace enabled.
      {error && <pre>{error}</pre>}
    </Note>
  )
}

const Args = ({ args }: { args: Named[] }) =>
  args.length ? <KV rows={args.map((a) => [<span key="k">{a.name} <span className="muted mono">{a.type}</span></span>, <span key="v" className="mono">{a.value}</span>])} /> : <p className="muted">No arguments.</p>
const Raw = ({ value }: { value?: string }) => <div className="output tx-raw">{value && value !== '0x' ? value : <span className="muted">empty</span>}</div>

function Frame({ f }: { f: CallFrame }) {
  const labels = useStore((s) => s.labels)
  const cs = candidates(f.to, labels)
  const create = f.type.startsWith('CREATE')
  const call = create ? undefined : decodeCall(f.input, cs)
  const out = !create && !f.error && f.output && f.output !== '0x' ? decodeOutput(f.input, f.output, cs) : undefined
  const reason = f.error ? decodeRevert(f.output, cs) ?? f.revertReason ?? f.error : undefined
  return (
    <div className="stack">
      <h3>{f.type}{call ? ` · ${call.name}` : ''}</h3>
      <KV rows={[
        ['From', <Hash key="f" value={f.from} />],
        ['To', <Hash key="t" value={f.to} />],
        ['Value', eth(f.value ?? '0x0')],
        ['Gas available', int(f.gas)],
        ['Gas used', int(f.gasUsed)],
        ...(reason ? [['Error', <span key="e" className="bad">{reason}</span>] as [ReactNode, ReactNode]] : []),
      ]} />
      {call && <Section title="Arguments"><Args args={call.args} /></Section>}
      <Section title={create ? 'Init code' : 'Input'}><Raw value={f.input} /></Section>
      <Section title={create ? 'Deployed code' : 'Output'}>{out && <div className="mono">{out}</div>}<Raw value={f.output} /></Section>
    </div>
  )
}

export function Calls({ data }: { data: TxData }) {
  const [frame, setFrame] = useState<CallFrame | null>(null)
  if (!data.receipt) return <Empty title="Not mined yet">The call trace appears once the transaction is in a block.</Empty>
  if (!data.root) return <div className="pad"><TraceMissing error={data.traceError} /></div>
  return (
    <div className="cols tx-calls">
      <div className="tx-scroll"><CallTree root={data.root} onSelect={setFrame} /></div>
      <div className="pad"><Frame f={frame ?? data.root} /></div>
    </div>
  )
}

export function Events({ data }: { data: TxData }) {
  const labels = useStore((s) => s.labels)
  useStore((s) => s.contracts)
  const [raw, setRaw] = useState(false)
  const logs = data.receipt?.logs ?? []
  if (!logs.length) return <Empty title="No events">{data.receipt?.status === '0x0' ? 'Logs are discarded when a transaction reverts.' : data.receipt ? 'This transaction emitted no logs.' : 'Logs appear once the transaction is mined.'}</Empty>
  return (
    <div className="pad">
      <Check checked={raw} onValue={setRaw}>Raw topics and data</Check>
      <div>
        {logs.map((l, i) => {
          const e = decodeLog(l, candidates(l.address, labels))
          return (
            <Section key={i} title={`${i}. ${e?.name ?? 'Unrecognised event'}`} actions={<Hash value={l.address} />}>
              {raw || !e ? (
                <KV rows={[...l.topics.map((t: Hex, n): [ReactNode, ReactNode] => [`topic${n}`, <span key={n} className="mono">{t}</span>]), ['data', <span key="d" className="mono">{l.data}</span>]]} />
              ) : <>{e.plugin && <PluginMark plugin={e.plugin} />}<Args args={e.args} /></>}
            </Section>
          )
        })}
      </div>
    </div>
  )
}

export function RawJson({ data }: { data: TxData }) {
  const json = JSON.stringify({ transaction: data.tx, receipt: data.receipt }, null, 2)
  return (
    <div className="pad">
      <div><Button small onClick={() => navigator.clipboard.writeText(json)}>Copy JSON</Button></div>
      <div className="output">{json}</div>
    </div>
  )
}
