import { useEffect, useRef, useState } from 'react'
import { decodeFunctionResult, encodeFunctionData, toFunctionSelector, toHex, type AbiFunction, type Hex } from 'viem'
import { Badge, Button, ErrorBox, Hash, KV } from '../components/ui'
import { Icon } from '../components/Icon'
import { decodeLog, formatValue } from '../lib/abi'
import { rpc, send } from '../lib/chain'
import { int } from '../lib/format'
import { debug, openTx, shared, useChainState } from '../store'
import type { Contract, RpcReceipt, TxRequest } from '../types'
import { failure, ParamInputs, parseAll, parseValue, signature, ValueField, type Failure } from './interact-form'

type Outcome =
  | { kind: 'read'; request: TxRequest; rows: { name: string; type: string; value: string }[] }
  | { kind: 'sent'; request: TxRequest; receipt: RpcReceipt; reason?: Failure }
  | { kind: 'failed'; request: TxRequest; error: Failure }

export function FunctionCard({ fn, contract, address, from }: { fn: AbiFunction; contract: Contract; address: Hex; from: Hex }) {
  const isRead = fn.stateMutability === 'view' || fn.stateMutability === 'pure'
  const [open, setOpen] = useState(false)
  const [values, setValues] = useState<string[]>([])
  const [value, setValue] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [result, setResult] = useState<Outcome | null>(null)
  const chain = useChainState()
  const latest = useRef(0)

  const request = (): TxRequest | undefined => {
    setSubmitted(true)
    const parsed = parseAll(fn.inputs, values)
    const { wei, error } = parseValue(value)
    if (!parsed.ok || error) return
    const data = encodeFunctionData({ abi: [fn], functionName: fn.name, args: parsed.args })
    return { from, to: address, data, value: wei ? toHex(wei) : undefined }
  }

  const query = async (req: TxRequest) => {
    const id = ++latest.current
    let next: Outcome
    try {
      const data = await rpc<Hex>('eth_call', req, 'latest')
      const out = decodeFunctionResult({ abi: [fn], functionName: fn.name, data })
      const list = fn.outputs.length === 1 ? [out] : ((out ?? []) as unknown[])
      next = { kind: 'read', request: req, rows: fn.outputs.map((o, i) => ({ name: o.name || (fn.outputs.length > 1 ? `[${i}]` : 'result'), type: o.type, value: formatValue(list[i]) })) }
    } catch (e) {
      next = { kind: 'failed', request: req, error: failure(e, contract) }
    }
    if (id === latest.current) setResult(next)
  }

  // Keep a shown result in step with the chain.
  useEffect(() => {
    if (isRead && result) void query(result.request)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain])

  const transact = async (force: boolean) => {
    const req = force ? result?.request : request()
    if (!req) return
    const id = ++latest.current
    const reason = force && result?.kind === 'failed' ? result.error : undefined
    let next: Outcome
    try {
      const receipt = await send(req, { contract, force })
      next = { kind: 'sent', request: req, receipt, reason }
    } catch (e) {
      next = { kind: 'failed', request: req, error: failure(e, contract) }
    }
    if (id === latest.current) setResult(next)
  }

  const run = () => {
    if (!isRead) return transact(false)
    const req = request()
    return req && query(req)
  }
  const selector = toFunctionSelector(fn)

  return (
    <li className="interact-fn">
      <button type="button" className="interact-fn-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="chevron" size={12} />
        <b title={signature(fn)}>{fn.name}</b>
        <span className="mono muted">{selector}</span>
        <Badge tone={fn.stateMutability === 'payable' ? 'info' : 'neutral'}>{fn.stateMutability}</Badge>
      </button>
      {open && (
        <div className="interact-fn-body">
          {fn.outputs.length > 0 && <span className="muted mono">returns ({fn.outputs.map((o) => `${o.type}${o.name ? ` ${o.name}` : ''}`).join(', ')})</span>}
          <ParamInputs inputs={fn.inputs} values={values} onValues={setValues} submitted={submitted} onSubmit={() => void run()} />
          {fn.stateMutability === 'payable' && <ValueField value={value} onValue={setValue} />}
          <div className="row">
            <Button small kind={isRead ? undefined : 'primary'} icon="play" onClick={run}>{isRead ? 'Call' : 'Send'}</Button>
            <Button small icon="bug" title="Trace in the debugger without mining" onClick={() => { const req = request(); if (req) debug({ kind: 'call', request: req }) }}>Debug</Button>
          </div>
          {result && <Result result={result} contract={contract} onForce={isRead ? undefined : () => transact(true)} />}
        </div>
      )}
    </li>
  )
}

function Result({ result, contract, onForce }: { result: Outcome; contract: Contract; onForce?: () => Promise<void> }) {
  if (result.kind === 'read') {
    return <div className="interact-result" aria-live="polite">{result.rows.length ? <KV rows={result.rows.map((r) => [<span title={r.type}>{r.name}</span>, <span className="mono">{r.value}</span>])} /> : <span className="muted">Call succeeded with no return value.</span>}</div>
  }
  if (result.kind === 'failed') {
    return (
      <div className="interact-result" aria-live="polite">
        <ErrorBox error={result.error.message} detail={result.error.data && result.error.data !== '0x' ? `Revert data: ${result.error.data}` : undefined} />
        {result.error.reverted && (
          <div className="row">
            <Button small icon="bug" onClick={() => debug({ kind: 'call', request: result.request })}>Debug this revert</Button>
            {onForce && <Button small title="Mine the failing transaction so it can be inspected" onClick={onForce}>Send anyway</Button>}
          </div>
        )}
      </div>
    )
  }
  return <Receipt receipt={result.receipt} reason={result.reason} contract={contract} />
}

export function Receipt({ receipt, reason, contract }: { receipt: RpcReceipt; reason?: Failure; contract: Contract }) {
  const ok = receipt.status !== '0x0'
  return (
    <div className="interact-result" aria-live="polite">
      <div className="row">
        <Badge tone={ok ? 'good' : 'critical'}>{ok ? 'Success' : 'Reverted'}</Badge>
        <span className="muted">{int(receipt.gasUsed)} gas · block {int(receipt.blockNumber)}</span>
        <Button small kind="ghost" onClick={() => openTx(receipt.transactionHash)}>Open transaction</Button>
      </div>
      {reason && <span className="bad">{reason.message}</span>}
      {receipt.logs.map((l) => {
        const d = decodeLog(l, [contract, ...shared.known()])
        return (
          <div key={l.logIndex} className="interact-event">
            <span><span className="muted">event </span><b>{d?.name ?? 'unknown'}</b> <Hash value={l.address} /></span>
            {d ? d.args.map((a) => <span key={a.name} className="mono"><span className="muted">{a.name}: </span>{a.value}</span>) : <span className="mono">{l.topics[0]}</span>}
          </div>
        )
      })}
    </div>
  )
}
