import { useEffect, useMemo, useState } from 'react'
import type { Hex } from 'viem'
import { create } from 'zustand'
import { cx, Badge, Hash, Tabs } from '../components/ui'
import { decodeCall, decodeOutput, decodeRevert, functionOf } from '../lib/abi'
import { pad32, storageAt } from '../lib/evm'
import { useLabels } from '../components/labels'
import { int, short } from '../lib/format'
import { layoutsOf, workedIn } from '../lib/proxy'
import { BY_NAME } from '../lib/opcodes'
import { shared, useStore } from '../store'
import { creationName } from './dbg-creation'
import type { useContracts } from './dbg-names'
import type { Run } from './dbg-load'
import { memHex, preimages, slotNamer, word } from './dbg-trace'
import { noVariables, VarsView } from './dbg-vars'

type Names = ReturnType<typeof useContracts>

/** How many items an opcode removes and adds, to tell which stack entries are new. */
function effect(op: string): [number, number] {
  if (op.startsWith('DUP')) return [0, 1]
  if (op.startsWith('SWAP')) return [0, 0]
  const info = BY_NAME.get(op)
  return info ? [info.inputs.length, info.outputs.length] : [0, 0]
}

export function StackView({ run, i, against }: { run: Run; i: number; /** Stack of the same instruction in the run compared with. */ against?: Hex[] }) {
  const [dec, setDec] = useState(false)
  const s = run.steps[i]
  // After missing steps there is nothing to compare with.
  const prev = s.gap ? undefined : run.steps[i - 1]
  const same = prev && prev.depth === s.depth
  const inputs = useMemo(() => {
    const info = BY_NAME.get(s.op)
    if (s.op.startsWith('DUP')) return { [Number(s.op.slice(3)) - 1]: 'copied' } as Record<number, string>
    if (s.op.startsWith('SWAP')) return { 0: 'swap', [Number(s.op.slice(4))]: 'swap' } as Record<number, string>
    return Object.fromEntries((info?.inputs ?? []).map((n, k) => [k, n]))
  }, [s.op])
  const changed = (k: number) => {
    if (!prev) return false
    // After a call returns, the success flag on top is the only new value.
    if (!same) return prev.depth > s.depth && k === 0
    const [, outputs] = effect(prev.op)
    if (prev.op.startsWith('SWAP')) return k === 0 || k === Number(prev.op.slice(4))
    return k < outputs
  }
  return (
    <div className="dbg-pane fill">
      <header>
        <h3>Stack <span className="muted">{s.stack.length}</span></h3>
        <Tabs value={dec ? 'dec' : 'hex'} onValue={(v) => setDec(v === 'dec')} tabs={[{ id: 'hex', label: 'Hex' }, { id: 'dec', label: 'Dec' }]} />
      </header>
      <div className="grow">
        {!s.stack.length && <p className="dbg-none">Empty before this instruction.</p>}
        {[...s.stack].reverse().map((v, k) => (
          <div key={k} className={cx('dbg-item', changed(k) && 'changed', k in inputs && 'used')}>
            <span className="dbg-idx">{k}</span>
            <code>{dec ? BigInt(v).toString() : `0x${BigInt(v).toString(16)}`}</code>
            {k in inputs && <span className="dbg-tag">{inputs[k]}</span>}
            {changed(k) && <span className="dbg-tag new">new</span>}
            {against && against[against.length - 1 - k] !== v && <span className="dbg-tag new">differs</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

function MemoryView({ run, i }: { run: Run; i: number }) {
  const s = run.steps[i]
  if (!run.trace.memory) return <p className="dbg-none">Memory was not recorded. It is copied at every step, and for this trace that would be too much data.</p>
  const now = memHex(s)
  const prev = s.gap ? undefined : run.steps[i - 1]
  const before = prev && prev.depth === s.depth ? memHex(prev) : now
  if (!now) return <p className="dbg-none">Nothing has been written to memory in this frame yet.</p>
  const rows = Math.ceil(now.length / 64)
  const touched = (byte: number) => now.substr(byte * 2, 2) !== (before.substr(byte * 2, 2) || '00') || byte * 2 >= before.length
  // The written range is known exactly for the simple stores, even when the value did not change.
  const store = prev && prev.depth === s.depth && /^MSTORE8?$/.test(prev.op) ? { at: Number(BigInt(prev.stack.at(-1)!)), len: prev.op === 'MSTORE' ? 32 : 1 } : undefined
  const hot = (byte: number) => (store ? byte >= store.at && byte < store.at + store.len : before !== now && touched(byte))
  const shown = Math.min(rows, 512)
  return (
    <div className="dbg-mem">
      {Array.from({ length: shown }, (_, r) => {
        const bytes = now.slice(r * 64, r * 64 + 64).match(/../g) ?? []
        return (
          <div key={r} className="dbg-mem-row">
            <span className="dbg-idx">0x{(r * 32).toString(16).padStart(3, '0')}</span>
            <code>
              {[0, 16].map((half) => (
                <span key={half} className="dbg-half">
                  {bytes.slice(half, half + 16).map((b, k) => <span key={k} className={cx(hot(r * 32 + half + k) && 'changed', b === '00' && 'zero', k === 7 && 'gap')}>{b}</span>)}
                </span>
              ))}
            </code>
            <code className="dbg-ascii">{bytes.map((b) => { const n = parseInt(b, 16); return n >= 32 && n < 127 ? String.fromCharCode(n) : '·' }).join('')}</code>
          </div>
        )
      })}
      {rows > shown && <p className="dbg-none">{int((rows - shown) * 32)} further bytes not shown.</p>}
    </div>
  )
}

function StorageView({ run, i, names }: { run: Run; i: number; names: Names }) {
  const seen = useMemo(() => preimages(run.steps), [run])
  const worked = useMemo(() => workedIn(run.frames), [run])
  const s = run.steps[i]
  const who = s.storageAddress
  // State before this instruction, consistent with the stack and memory shown.
  const slots = storageAt(run.steps, i - 1).get(who ?? 'new contract')
  const label = slotNamer(layoutsOf(who, worked, names.contract), seen)
  const touching = /^S(LOAD|STORE)$/.test(s.op) && s.stack.length ? pad32(s.stack.at(-1)!) : undefined
  const frame = run.frames[run.frameOf[i]]
  return (
    <>
      <p className="dbg-sub">
        Account {who && names.bare(who) === short(who) ? null : names.bare(who)} {who && <Hash value={who} label={false} />}
        {s.storageAddress !== s.codeAddress && s.codeAddress && <> · running code of {names.name(s.codeAddress)}</>}
        {frame.rolledBack && <> <Badge tone="warning">This frame's writes are rolled back</Badge></>}
      </p>
      {!!run.trace.skipped && <p className="dbg-sub muted">Only the steps shown count here. Slots used only in the left-out steps are not listed.</p>}
      {!slots?.size && <p className="dbg-none">No slot of this account has been read or written {run.trace.skipped ? 'in the steps shown so far' : 'so far'}{touching ? `; ${s.op} is about to access slot ${word(BigInt(touching))}` : ''}.</p>}
      {!!slots?.size && (
        <table className="table dbg-slots">
          <thead><tr><th>Slot</th><th>Value</th><th>Access</th></tr></thead>
          <tbody>
            {[...slots].map(([slot, v]) => (
              <tr key={slot} className={cx(slot === touching && 'on')}>
                <td title={slot}><code>{word(BigInt(slot))}</code>{label(slot) && <small>{label(slot)}</small>}</td>
                <td title={v.value}><code>{word(BigInt(v.value))}</code></td>
                <td>{v.written ? 'written' : 'read'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}

function DataBlock({ data }: { data: Hex }) {
  if (data === '0x') return <p className="dbg-none">Empty.</p>
  const h = data.slice(2)
  const head = h.length % 64 === 8 ? h.slice(0, 8) : ''
  const words = h.slice(head.length).match(/.{1,64}/g) ?? []
  return (
    <div className="dbg-data">
      {head && <div><span className="dbg-idx">selector</span><code>0x{head}</code></div>}
      {words.slice(0, 256).map((w, k) => <div key={k}><span className="dbg-idx">0x{(head.length / 2 + k * 32).toString(16)}</span><code>{w}</code></div>)}
    </div>
  )
}

function CalldataView({ run, i, names }: { run: Run; i: number; names: Names }) {
  const frame = run.frames[run.frameOf[i]]
  if (frame.input === undefined) return <p className="dbg-none">What this call was given is not known: memory was not recorded for this trace, and the code did not read all of it word by word.</p>
  const c = names.contract(frame.codeAddress)
  const decoded = decodeCall(frame.input, c ? [c, ...shared.known()] : shared.known())
  return (
    <>
      <p className="dbg-sub">{int((frame.input.length - 2) / 2)} bytes{frame.type.startsWith('CREATE') ? ' of init code' : ''}</p>
      {decoded && <pre className="dbg-decoded">{decoded.name}({decoded.args.map((a) => `\n  ${a.name}: ${a.value}`).join(',')}{decoded.args.length ? '\n' : ''})</pre>}
      <DataBlock data={frame.input} />
    </>
  )
}

function FramesView({ run, i, names, seek }: { run: Run; i: number; names: Names; seek: (i: number) => void }) {
  const labels = useLabels()
  const current = run.frameOf[i]
  const active = new Set<number>()
  for (let f = current; f >= 0; f = run.frames[f].parent) active.add(f)
  // The last call that returned into the current frame supplies RETURNDATA.
  const returned = [...run.frames].reverse().find((f) => f.parent === current && f.end < i)
  const depth = (f: number): number => (run.frames[f].parent < 0 ? 0 : 1 + depth(run.frames[f].parent))
  return (
    <>
      {!!run.trace.skipped && <p className="dbg-sub muted">Calls that returned in the left-out steps are not listed.</p>}
      <ul className="dbg-frames">
        {run.frames.slice(0, 500).map((f) => {
          const c = names.contract(f.codeAddress)
          const known = c ? [c, ...shared.known()] : shared.known()
          const call = f.input && !f.type.startsWith('CREATE') ? decodeCall(f.input, known) : undefined
          const name = !call && f.selector ? functionOf(f.selector, known) : undefined
          const out = f.failed ? decodeRevert(f.output, known) : f.input && f.output && f.output !== '0x' && !f.type.startsWith('CREATE') ? decodeOutput(f.input, f.output, known) : undefined
          return (
            <li key={f.id}>
              <button type="button" className={cx(active.has(f.id) && 'active', f.id === current && 'current')} style={{ paddingLeft: 8 + depth(f.id) * 14 }} onClick={() => seek(f.start)}>
                <span className="dbg-type">{f.type}</span>
                <span className="dbg-target">{f.type.startsWith('CREATE') ? creationName(f, labels, f.storageAddress ? names.name(f.storageAddress) : 'contract') : names.name(f.codeAddress)}{call ? `.${call.name}(${call.args.map((a) => a.value).join(', ')})` : name ? `.${name}(…)` : ''}</span>
                {f.value ? <span className="dbg-value">{f.value.toString()} wei</span> : null}
                {f.failed ? <Badge tone="critical">Reverted{out ? `: ${out}` : ''}</Badge> : f.rolledBack ? <Badge tone="warning">Rolled back</Badge> : out ? <span className="muted">→ {out}</span> : null}
                {f.partial && <span className="muted">steps left out</span>}
              </button>
            </li>
          )
        })}
      </ul>
      {returned && (
        <>
          <p className="dbg-sub">Return data from the last call ({returned.type} {names.name(returned.codeAddress)})</p>
          {returned.output !== undefined && run.trace.memory ? <DataBlock data={returned.output} /> : <p className="dbg-none">Not recorded without memory.</p>}
        </>
      )}
    </>
  )
}

/** What someone wants to look at is not another thing in the next run. */
const useChosen = create<{ tab?: StateTab }>(() => ({}))
export type StateTab = 'vars' | 'memory' | 'storage' | 'calldata' | 'frames'
export function StateView({ run, i, valued, names, seek }: { run: Run; i: number; /** The step at which variables are read. */ valued: number; names: Names; seek: (i: number) => void }) {
  const op = run.steps[i].op
  const project = useStore((s) => !!s.project)
  const first = (): StateTab => (!noVariables(run, names, project) ? 'vars' : run.frames.length > 1 ? 'frames' : 'storage')
  const { tab: chosen } = useChosen()
  const tab = chosen ?? first()
  // Reading them takes a second run. It begins when they are looked at, and then goes on behind another tab.
  const [read, setRead] = useState(tab === 'vars')
  useEffect(() => { if (tab === 'vars') setRead(true) }, [tab])
  return (
    <div className="dbg-pane fill">
      <Tabs value={tab} onValue={(tab) => useChosen.setState({ tab })} tabs={[
        { id: 'vars', label: 'Variables' },
        { id: 'memory', label: /^M(STORE8?|LOAD|COPY)$|COPY$/.test(op) ? 'Memory •' : 'Memory' },
        { id: 'storage', label: /^[ST](LOAD|STORE)$/.test(op) ? 'Storage •' : 'Storage' },
        { id: 'calldata', label: op.startsWith('CALLDATA') ? 'Calldata •' : 'Calldata' },
        { id: 'frames', label: 'Call frames', count: run.frames.length },
      ]} />
      <div className="grow" hidden={tab !== 'vars'}>{read && <VarsView run={run} k={valued} names={names} />}</div>
      <div className="grow" hidden={tab === 'vars'}>
        {tab === 'vars' ? null : tab === 'memory' ? <MemoryView run={run} i={i} /> : tab === 'storage' ? <StorageView run={run} i={i} names={names} /> : tab === 'calldata' ? <CalldataView run={run} i={i} names={names} /> : <FramesView run={run} i={i} names={names} seek={seek} />}
      </div>
    </div>
  )
}
