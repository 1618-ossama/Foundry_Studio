import { useMemo, useState } from 'react'
import { toHex, type Hex } from 'viem'
import { Button, ErrorBox, Field, Input, Select } from '../components/ui'
import { parseAmount } from '../lib/abi'
import { assemble } from '../lib/evm'
import { errText, int, short } from '../lib/format'
import { set, useStore, type DebugTarget } from '../store'
import { extras, PLAYGROUND_GAS, type Run } from './dbg-load'
import { EXAMPLES } from './dbg-examples'

const HEX = /^0x([0-9a-f]{2})*$/i

/** Edits the inputs of the run on screen and simulates it again. */
export function Rerun({ run, onRun, onTarget }: { run: Run; onRun?: () => void; /** Takes the edited run instead of the debugger. */ onTarget?: (target: DebugTarget) => void }) {
  const accounts = useStore((s) => s.accounts)
  const labels = useStore((s) => s.labels)
  const code = run.target.kind === 'code' ? run.target : undefined
  const [asm, setAsm] = useState(code?.asm ?? '')
  const [from, setFrom] = useState<string>(run.from)
  const [to, setTo] = useState<string>(run.to ?? '')
  const [value, setValue] = useState(run.value.toString())
  const [gas, setGas] = useState(run.gasLimit ? Number(run.gasLimit).toString() : '')
  const [data, setData] = useState<string>(run.input)
  const [error, setError] = useState<string>()
  const asmError = useMemo(() => {
    if (!code) return
    try {
      assemble(asm)
    } catch (e) {
      return errText(e)
    }
  }, [asm, !!code])
  const badLine = asmError && /^Line (\d+)/.exec(asmError)?.[1]

  const submit = () => {
    try {
      const isAddress = (a: string) => /^0x[0-9a-f]{40}$/i.test(a.trim())
      if (!isAddress(from)) throw new Error('From is not an address')
      if (!code && to.trim() && !isAddress(to)) throw new Error('To is not an address (leave it empty to simulate a deployment)')
      if (!HEX.test(data.trim())) throw new Error('Calldata must be 0x-prefixed hex with an even number of digits')
      const wei = toHex(parseAmount(value || '0'))
      const limit = gas.trim() ? toHex(parseAmount(gas, 'gas')) : undefined
      let target: DebugTarget
      if (code) {
        target = { kind: 'code', asm, calldata: data.trim() as Hex, value: wei }
        extras.set(target, { from: from.trim() as Hex, gas: limit })
      } else {
        const original = run.target.kind === 'call' ? run.target.code : undefined
        target = { kind: 'call', request: { from: from.trim() as Hex, to: (to.trim() || undefined) as Hex | undefined, data: data.trim() as Hex, value: wei, gas: limit }, code: original }
        extras.set(target, { place: run.place })
      }
      setError(undefined)
      onRun?.()
      if (onTarget) onTarget(target)
      else set({ debugTarget: target })
    } catch (e) {
      setError(errText(e))
    }
  }
  return (
    <form className="section dbg-rerun" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <header><h3>{onTarget ? 'Run B with changed inputs' : 'Modify and re-run'}</h3><span className="muted">{run.place ? `Simulated in the original's place: block ${int(run.place.block)}, transaction ${int(run.place.index)}` : 'Simulated on the latest state'}; nothing is mined</span></header>
      {code && (
        <div className="stack">
          <Field label="Example program">
            <Select value={EXAMPLES.find((e) => e.asm === asm)?.name ?? ''} onValue={(n) => { const e = EXAMPLES.find((x) => x.name === n); if (e) setAsm(e.asm) }}
              options={[{ value: '', label: 'Custom' }, ...EXAMPLES.map((e) => e.name)]} />
          </Field>
          <Field label="Assembly (name: defines a label, @name pushes it, ; comments)">
            <textarea className="input mono dbg-asm" rows={12} spellCheck={false} value={asm} onChange={(e) => setAsm(e.target.value)} />
          </Field>
          {asmError && <ErrorBox error={asmError} detail={badLine ? asm.split('\n')[Number(badLine) - 1]?.trim() : undefined} />}
        </div>
      )}
      <div className="dbg-fields">
        <Field label="From">
          <Input mono list="dbg-accounts" value={from} onValue={setFrom} />
        </Field>
        {!code && <Field label="To"><Input mono value={to} onValue={setTo} placeholder="Empty: deploy" /></Field>}
        <Field label="Value (wei, or 1 ether)"><Input mono value={value} onValue={setValue} /></Field>
        <Field label="Gas limit"><Input mono value={gas} onValue={setGas} placeholder={code ? int(PLAYGROUND_GAS) : 'Node default'} /></Field>
        <Field label="Calldata"><Input mono value={data} onValue={setData} /></Field>
      </div>
      <datalist id="dbg-accounts">{accounts.map((a) => <option key={a} value={a}>{labels[a.toLowerCase()]?.name ?? short(a)}</option>)}</datalist>
      {error && <ErrorBox error={error} />}
      <div className="row"><Button kind="primary" icon="play" disabled={!!asmError} onClick={submit}>{onTarget ? 'Run as B' : 'Re-run'}</Button></div>
    </form>
  )
}
