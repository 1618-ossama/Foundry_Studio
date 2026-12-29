import { useState } from 'react'
import type { Hex } from 'viem'
import { decodeLog, decodeOutput, decodeRevert } from '../lib/abi'
import { eth, int, short } from '../lib/format'
import { candidates, decodeCallAt } from '../plugins/registry'
import { useStore } from '../store'
import type { CallFrame } from '../types'
import { Icon } from './Icon'
import { useLabels } from './labels'
import { AddressName, cx, PluginMark } from './ui'

/** Expandable, ABI-decoded call trace. */
export function CallTree({ root, onSelect }: { root: CallFrame; onSelect?: (f: CallFrame) => void }) {
  const total = Number(root.gasUsed) || 1
  return <div className="call-tree"><Row f={root} depth={0} total={total} onSelect={onSelect} /></div>
}

function Row({ f, depth, total, onSelect }: { f: CallFrame; depth: number; total: number; onSelect?: (f: CallFrame) => void }) {
  const [open, setOpen] = useState(depth < 4)
  const labels = useLabels()
  useStore((s) => s.contracts) // re-decode once ABIs load
  const cs = candidates(f.to, labels)
  const create = f.type.startsWith('CREATE')
  const d = create || !f.to ? undefined : decodeCallAt(f.to, f.input, labels)
  const out = f.output && f.output !== '0x' && !f.error && !create ? decodeOutput(f.input, f.output, cs) : undefined
  const kids = (f.calls?.length ?? 0) + (f.logs?.length ?? 0)
  return (
    <>
      <div className={cx('call-row', f.error && 'failed')} style={{ paddingLeft: 6 + depth * 18 }} onClick={() => onSelect?.(f)} tabIndex={onSelect ? 0 : undefined} role={onSelect && 'button'} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onSelect?.(f) }}>
        <button type="button" className={cx('twist', open && 'open')} aria-label={open ? 'Collapse' : 'Expand'} disabled={!kids} onClick={(e) => { e.stopPropagation(); setOpen(!open) }}>{kids > 0 && <Icon name="chevron" size={12} />}</button>
        <span className={cx('call-type', f.type.toLowerCase())}>{f.type}</span>
        <span className="call-sig" title={f.input}>
          <b>{f.to ? <AddressName address={f.to} known={labels[f.to.toLowerCase()]} /> : 'new contract'}</b>{create ? '' : '.'}{create ? '' : d ? <><em title={d.guess}>{d.name}</em>({d.args.map((a) => `${a.name}: ${a.value.length > 42 ? short(a.value) : a.value}`).join(', ')})</> : f.input === '0x' ? <em>receive</em> : <em>{f.input.slice(0, 10)}</em>}
          {f.value && BigInt(f.value) > 0n && <span className="call-value"> + {eth(f.value)}</span>}
          {out && out !== '()' && <span className="muted"> → {out.length > 80 ? `${out.slice(0, 80)}…` : out}</span>}
          {f.error && <span className="call-error"> ✕ {decodeRevert(f.output as Hex, cs) ?? f.revertReason ?? f.error}</span>}
        </span>
        <span className="call-gas"><i style={{ width: `${(Number(f.gasUsed) / total) * 100}%` }} />{int(f.gasUsed)}</span>
      </div>
      {open && inOrder(f).map((k, i) => {
        if ('call' in k) return <Row key={i} f={k.call} depth={depth + 1} total={total} onSelect={onSelect} />
        const e = decodeLog(k.log, candidates(k.log.address, labels))
        return <div key={i} className="call-row log" style={{ paddingLeft: 24 + depth * 18 }}><span className="call-type event">EVENT</span><span className="call-sig">{e ? <>{e.plugin && <PluginMark plugin={e.plugin} />}<em>{e.name}</em>({e.args.map((a) => `${a.name}: ${a.value.length > 42 ? short(a.value) : a.value}`).join(', ')})</> : <em>{short(k.log.topics[0])}</em>}</span></div>
      })}
    </>
  )
}

/** Interleaves events with subcalls: a log's `position` is how many subcalls preceded it. */
function inOrder(f: CallFrame) {
  const calls = f.calls ?? []
  const logs = (f.logs ?? []).map((log) => ({ log, at: log.position === undefined ? calls.length : Number(log.position) }))
  return [...calls.keys(), calls.length].flatMap((i) => [...logs.filter((l) => l.at === i), ...(calls[i] ? [{ call: calls[i] }] : [])])
}
