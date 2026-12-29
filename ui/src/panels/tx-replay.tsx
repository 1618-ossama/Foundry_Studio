import { useState } from 'react'
import { encodeFunctionData, formatEther, toFunctionSelector, toHex, type Abi, type AbiFunction, type Hex } from 'viem'
import { AccountSelect, Badge, Button, ErrorBox, Field, Input, KV, Modal, Note, Tabs } from '../components/ui'
import { decodeRevert, parseAmount, parseArg } from '../lib/abi'
import { doubtAbout, placeOf, send, simulate } from '../lib/chain'
import { errText, int } from '../lib/format'
import { candidates } from '../plugins/registry'
import { openPanel, openTx, useStore } from '../store'
import type { Trace, TxRequest } from '../types'
import { put, useCompare } from './cmp-state'
import { extras } from './dbg-load'
import { decodedCall, type TxData } from './tx-data'

export function Replay({ data, onClose }: { data: TxData; onClose: () => void }) {
  const { tx, receipt } = data
  const labels = useStore((s) => s.labels)
  const accounts = useStore((s) => s.accounts)
  const cs = candidates(tx.to ?? undefined, labels)
  const call = decodedCall(tx, labels)
  const item = (call?.abi as Abi | undefined)?.find((i): i is AbiFunction => i.type === 'function' && toFunctionSelector(i) === tx.input.slice(0, 10))

  const [from, setFrom] = useState<string>(() => accounts.find((a) => a.toLowerCase() === tx.from.toLowerCase()) ?? accounts[0] ?? tx.from)
  const [value, setValue] = useState(() => (BigInt(tx.value) ? `${formatEther(BigInt(tx.value))} ether` : '0'))
  const [gas, setGas] = useState(String(Number(tx.gas)))
  const [calldata, setCalldata] = useState<string>(tx.input)
  const [args, setArgs] = useState<string[]>(() => call?.args.map((a, i) => (item?.inputs[i].type === 'string' ? a.value.replace(/^"(.*)"$/s, '$1') : a.value)) ?? [])
  const [mode, setMode] = useState<'args' | 'data'>(item?.inputs.length ? 'args' : 'data')
  const place = placeOf(tx)
  const [result, setResult] = useState<{ trace?: Trace; error?: string; doubt?: string }>({})

  const request = (): TxRequest => {
    let input = calldata.trim()
    if (mode === 'args' && item) {
      // Struct and array values are shown as { name: value } text, so only re-encode what was edited.
      const edited = call!.args.some((a, i) => args[i] !== a.value && args[i] !== a.value.replace(/^"(.*)"$/s, '$1'))
      input = edited ? encodeFunctionData({ abi: [item], functionName: item.name, args: item.inputs.map((p, i) => parseArg(p, args[i])) }) : tx.input
    }
    if (!/^0x([0-9a-f]{2})*$/i.test(input)) throw new Error('Calldata must be 0x-prefixed hex with an even number of digits.')
    const limit = parseAmount(gas, 'Gas limit')
    return { from: from as Hex, to: tx.to ?? undefined, data: input as Hex, value: toHex(parseAmount(value)), gas: toHex(limit) }
  }
  const attempt = async (f: () => Promise<void>) => {
    setResult({})
    try {
      await f()
    } catch (e) {
      setResult({ error: errText(e) })
    }
  }
  const tryOut = () => attempt(async () => {
    const [trace, doubt] = await Promise.all([simulate(request(), place), place && doubtAbout(place)])
    setResult({ trace, doubt })
  })
  const submit = () => attempt(async () => {
    const r = await send(request(), { force: true })
    onClose()
    openTx(r.transactionHash)
  })

  /** The original next to the changed call, which runs in the original's place. */
  const compare = () => attempt(async () => {
    const req = request()
    const target = { kind: 'call' as const, request: req }
    extras.set(target, { place })
    useCompare.setState({ a: undefined, b: undefined })
    void put('a', { kind: 'tx', hash: tx.hash })
    void put('b', target)
    onClose()
    openPanel('compare')
  })

  const { trace } = result
  const before = Number(receipt?.gasUsed ?? 0)
  const ok = receipt?.status !== '0x0'
  const delta = trace ? trace.gas - before : 0
  return (
    <Modal title="Replay with changes" onClose={onClose} footer={<><Button onClick={compare} disabled={!receipt} title="Step through the original and this call side by side">Compare step by step</Button><Button onClick={tryOut}>Simulate</Button><Button kind="primary" onClick={submit} disabled={!accounts.length}>Send transaction</Button></>}>
      <p className="muted">Simulate runs it in the original's place, after the transactions before it in block {int(tx.blockNumber ?? 0)}, and mines nothing. Send mines a real transaction on the current state, even if it reverts.</p>
      {accounts.length ? <AccountSelect value={from} onValue={setFrom} /> : <Field label="From" hint="This node has no unlocked accounts, so only simulation is possible."><Input mono value={from} onValue={setFrom} /></Field>}
      <div className="cols tx-pair">
        <Field label="Value" hint="wei, gwei or ether"><Input mono value={value} onValue={setValue} /></Field>
        <Field label="Gas limit"><Input mono inputMode="numeric" value={gas} onValue={setGas} /></Field>
      </div>
      {!!item?.inputs.length && <Tabs value={mode} onValue={setMode} tabs={[{ id: 'args', label: `${item.name} arguments` }, { id: 'data', label: 'Raw calldata' }]} />}
      {mode === 'args' && item ? item.inputs.map((p, i) => (
        <Field key={i} label={`${p.name || `arg${i}`} (${p.type})`}><Input mono value={args[i]} onValue={(v) => setArgs(args.map((a, n) => (n === i ? v : a)))} /></Field>
      )) : (
        <Field label={tx.to ? 'Calldata' : 'Init code'}><textarea className="input mono" rows={4} spellCheck={false} value={calldata} onChange={(e) => setCalldata(e.target.value)} /></Field>
      )}
      {result.error && <ErrorBox error={result.error} />}
      {trace && (
        <div className="stack" aria-live="polite">
          <KV rows={[
            ['Original', <span key="o" className="row"><Badge tone={ok ? 'good' : 'critical'}>{ok ? 'Success' : 'Reverted'}</Badge>{int(before)} gas</span>],
            ['Simulated', <span key="s" className="row"><Badge tone={trace.failed ? 'critical' : 'good'}>{trace.failed ? 'Reverted' : 'Success'}</Badge>{int(trace.gas)} gas ({delta > 0 ? '+' : ''}{int(delta)})</span>],
            trace.failed
              ? ['Reason', decodeRevert(trace.returnValue.startsWith('0x') ? trace.returnValue : `0x${trace.returnValue}`, cs) ?? 'No revert data was returned']
              : ['Return data', <span key="r" className="mono">{tx.to ? trace.returnValue || '0x' : 'deployed code'}</span>],
          ]} />
          {result.doubt && <Note tone="warning">{result.doubt}</Note>}
        </div>
      )}
    </Modal>
  )
}
