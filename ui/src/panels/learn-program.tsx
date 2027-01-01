import { useState } from 'react'
import { toHex, type Hex } from 'viem'
import { Button, cx, Field, Input, Slider, Stat, Stats, Badge } from '../components/ui'
import { traceCall, type StepTrace } from '../lib/chain'
import { analyzeTrace, assemble, disassemble, gasLeft, pad32, storageAt, type Step } from '../lib/evm'
import { parseAmount } from '../lib/abi'
import { int } from '../lib/format'
import { debug, get } from '../store'
import { useRun } from './learn-common'
import type { WidgetProps } from './learn-types'

/** An address with no code, which the trace temporarily gives the program. */
const TARGET: Hex = '0x00000000000000000000000000000000000c0de0'
/** Bounds a runaway loop; every built-in program needs far less. */
const GAS = 1_000_000
const trim = (w: string) => `0x${BigInt(w.startsWith('0x') ? w : `0x${w}`).toString(16)}`

interface Run { trace: StepTrace; /** Paid before the first step. */ before: number; steps: Step[]; ops: ReturnType<typeof disassemble>; storage: [string, string][] }

export function Program({ widget, onResult }: WidgetProps<'program'>) {
  const [asm, setAsm] = useState(widget.asm)
  const [calldata, setCalldata] = useState(widget.calldata ?? '')
  const [value, setValue] = useState(widget.value ?? '')
  const [done, setDone] = useState<Run>()
  const [at, setAt] = useState(0)
  const { busy, run, box } = useRun()

  const inputs = () => {
    const code = assemble(asm)
    const data = (calldata.trim() || '0x') as Hex
    if (!/^0x([0-9a-f]{2})*$/i.test(data)) throw new Error('Calldata must be 0x-prefixed hex with whole bytes')
    return { code, data, value: value.trim() ? toHex(parseAmount(value)) : undefined }
  }
  const go = () => run(async () => {
    const { code, data, value } = inputs()
    const trace = await traceCall({ from: get().accounts[0], to: TARGET, data, value, gas: toHex(GAS) }, code)
    const before = trace.structLogs.length ? GAS - gasLeft(trace.structLogs[0]) : trace.gas
    const steps = analyzeTrace(trace, TARGET, { before })
    const slots = [...(storageAt(steps, steps.length - 1).get(TARGET) ?? [])]
    setDone({ trace, before, steps, ops: disassemble(code), storage: slots.map(([k, v]) => [trim(k), trim(v.value)]) })
    setAt(0)
    const ret = trace.returnValue.replace(/^0x/, '')
    onResult({
      return: ret ? (ret.length === 64 ? trim(ret) : `0x${ret}`) : '',
      gas: String(trace.gas),
      status: trace.failed ? 'revert' : 'success',
      ...Object.fromEntries(slots.map(([k, v]) => [`slot:${BigInt(k)}`, trim(v.value)])),
    })
  })

  const step = done?.steps[Math.min(at, done.steps.length - 1)]
  const storage = done && step ? [...(storageAt(done.steps, step.index).get(TARGET) ?? [])] : []
  const ret = done?.trace.returnValue.replace(/^0x/, '')

  return (
    <div className="stack">
      <Field label="Assembly (editable)">
        <textarea className="input mono" rows={Math.min(14, asm.split('\n').length + 1)} value={asm} spellCheck={false} onChange={(e) => setAsm(e.target.value)} />
      </Field>
      <div className="row end">
        <Field label="Calldata (hex)"><Input mono value={calldata} onValue={setCalldata} placeholder="0x" /></Field>
        <div className="learn-narrow"><Field label="Value"><Input mono value={value} onValue={setValue} placeholder="0" /></Field></div>
      </div>
      <div className="row">
        <Button kind="primary" icon="play" disabled={busy} onClick={go}>{busy ? 'Running…' : 'Run'}</Button>
        <Button icon="bug" onClick={() => run(async () => {
          const { data, value } = inputs()
          debug({ kind: 'code', asm, calldata: data, value })
        })}>Open in debugger</Button>
      </div>
      {box}
      {done && (
        <>
          <Stats>
            <Stat label="Status" value={<Badge tone={done.trace.failed ? 'critical' : 'good'}>{done.trace.failed ? 'Reverted' : 'Success'}</Badge>} />
            <Stat label={`Gas, with ${int(done.before)} intrinsic`} value={int(done.trace.gas)} />
            {done.trace.truncated && <Stat label="Steps" value={<Badge tone="warning">Only the first {int(done.steps.length)}</Badge>} />}
            <Stat label="Sum of step costs" value={int(done.steps.at(-1)?.used ?? 0)} />
          </Stats>
          {ret ? <div><span className="muted">Returned </span><code className="learn-wrap">0x{ret}</code>{ret.length === 64 && <span className="muted"> = {BigInt(`0x${ret}`).toString()}</span>}</div> : <div className="muted">No return data.</div>}
        </>
      )}
      {done && step && (
        <div className="learn-stepper">
          <div className="row">
            <Button small icon="stepBack" aria-label="Previous instruction" disabled={at === 0} onClick={() => setAt(at - 1)} />
            <Button small icon="stepFwd" aria-label="Next instruction" disabled={at >= done.steps.length - 1} onClick={() => setAt(at + 1)} />
            <div className="grow"><Slider aria-label="Execution step" value={at} min={0} max={done.steps.length - 1} onValue={setAt} /></div>
            <span className="muted nowrap">Step {at + 1} of {done.steps.length}</span>
          </div>
          <div className="learn-machine">
            <Listing ops={done.ops} pc={step.pc} />
            <div>
              <h4>Stack (top first)</h4>
              <ol className="learn-words">{[...step.stack].reverse().map((w, i) => <li key={i}>{trim(w)}</li>)}{!step.stack.length && <li className="muted">empty</li>}</ol>
            </div>
            <div>
              <h4>Memory</h4>
              <ol className="learn-words">
                {(step.memory ?? []).map((w, i) => ({ w, i })).filter(({ w }, n, all) => BigInt(pad32(w)) !== 0n || n < 2 || n === all.length - 1).map(({ w, i }) => <li key={i}><span className="muted">{`0x${(i * 32).toString(16)}`}</span> {trim(w)}</li>)}
                {!step.memory?.length && <li className="muted">{done.trace.memory ? 'empty' : 'not recorded: the trace is too large'}</li>}
              </ol>
              <h4>Storage touched</h4>
              <ol className="learn-words">{storage.map(([k, v]) => <li key={k}><span className="muted">slot {trim(k)}</span> {trim(v.value)}</li>)}{!storage.length && <li className="muted">none</li>}</ol>
            </div>
          </div>
          <Stats>
            <Stat label="Instruction" value={step.op} />
            <Stat label="Cost" value={int(step.selfGas)} sub={step.stateGas > 0 && `${int(step.stateGas)} for new state`} />
            <Stat label="Gas left before it" value={int(step.gas)} />
            <Stat label="Memory words" value={step.memory?.length ?? 0} />
          </Stats>
        </div>
      )}
    </div>
  )
}

function Listing({ ops, pc }: { ops: Run['ops']; pc: number }) {
  return (
    <div>
      <h4>Code</h4>
      <ol className="learn-words" ref={(el) => {
        const row = el?.querySelector<HTMLElement>('.on')
        if (el && row) el.scrollTop = row.offsetTop - el.offsetTop - el.clientHeight / 2
      }}>
        {ops.map((o) => <li key={o.pc} className={cx(o.pc === pc && 'on')}><span className="muted">{o.pc}</span> {o.op} {o.data && trim(o.data)}</li>)}
      </ol>
    </div>
  )
}
