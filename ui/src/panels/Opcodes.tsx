import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { BarChart, Meter } from '../components/charts'
import { Badge, Button, cx, Empty, ErrorBox, Field, KV, Select, Tabs, Toolbar } from '../components/ui'
import { errText, int } from '../lib/format'
import { opClass, opcodesOf } from '../lib/opcodes'
import { ahead, holds, storing, today, upgradeDate, UPGRADES, type Upgrade } from '../lib/upgrades'
import { LAB, openPanel, useStore } from '../store'
import { ROW, VirtualList } from './dbg-list'
import { creationCode } from './dbg-creation'
import { SourcePane } from './dbg-source'
import { parseHex, program, target, type Program } from './ops-analyse'
import './Debugger.css'
import './Opcodes.css'

type Mode = 'runtime' | 'creation' | 'hex'
/** The rules of mainnet now, and those that come next there or, if nothing is to come, that were there before. */
const sides = (): { now: Upgrade; other: Upgrade; when: string } => {
  const now = today(), next = ahead()
  return next ? { now, other: next, when: `from ${next.name} on, ${upgradeDate(next)} on mainnet` } : { now, other: UPGRADES[UPGRADES.indexOf(now) - 1], when: `on chains without ${now.name}` }
}

/** Project and lab contracts may share a name. */
const idOf = (c: { name: string; lab?: boolean }) => (c.lab ? `lab:${c.name}` : c.name)

export default function Opcodes() {
  const project = useStore((s) => s.contracts)
  const selected = useStore((s) => s.selectedContract)
  const contracts = useMemo(() => [...project, ...LAB].filter((c) => c.deployedBytecode.length > 2), [project])
  const [mode, setMode] = useState<Mode>('runtime')
  const [name, setName] = useState(selected ?? '')
  const [hex, setHex] = useState('')
  useEffect(() => { if (selected) setName(selected) }, [selected])
  const contract = contracts.find((c) => idOf(c) === name) ?? contracts.find((c) => c.name === name) ?? contracts[0]

  const { p, error } = useMemo((): { p?: Program; error?: string } => {
    try {
      const code = parseHex(mode === 'hex' ? hex : mode === 'runtime' ? contract?.deployedBytecode ?? '' : contract?.bytecode ?? '')
      return { p: code ? program(code, mode === 'hex' ? undefined : contract?.abi) : undefined }
    } catch (e) {
      return { error: errText(e) }
    }
  }, [mode, hex, contract])

  return (
    <div className="ops fill">
      <Toolbar>
        <Tabs value={mode} onValue={setMode} tabs={[{ id: 'runtime', label: 'Runtime code' }, { id: 'creation', label: 'Creation code' }, { id: 'hex', label: 'Paste hex' }]} />
        {mode !== 'hex' && contract && (
          <div className="ops-pick">
            <Select aria-label="Contract" value={idOf(contract)} onValue={setName} options={contracts.map((c) => ({ value: idOf(c), label: c.lab ? `${c.name} (lab)` : c.name }))} />
          </div>
        )}
      </Toolbar>
      <div className="grow">
        {mode === 'hex' && (
          <div className="ops-paste">
            <Field label="Bytecode (hex)">
              <textarea className="input mono" rows={3} spellCheck={false} placeholder="0x6080604052…" value={hex} onChange={(e) => setHex(e.target.value)} />
            </Field>
          </div>
        )}
        {error ? <div className="pad"><ErrorBox error={error} /></div>
          : !p ? <Empty icon="code" title={mode === 'hex' ? 'Paste bytecode to disassemble it' : 'No bytecode'}>{mode !== 'hex' && <><p>Build a project to inspect its contracts.</p><Button onClick={() => openPanel('explorer', 'develop')}>Open explorer</Button></>}</Empty>
          : <Listing key={`${mode}:${p.code.length}:${contract?.name}`} p={p} mode={mode} contract={mode === 'hex' ? undefined : contract} />}
      </div>
    </div>
  )
}

/** What an instruction costs on mainnet now and, if that is different, on the other side of the nearest upgrade. */
function Price({ op }: { op: string }) {
  const { now, other, when } = useMemo(sides, [])
  const of = (u: Upgrade) => {
    const o = opcodesOf(u).find((x) => x.name === op)
    return o ? `${int(o.gas)}${o.more ? `; ${o.more}` : ''}` : undefined
  }
  const [a, b] = [of(now), of(other)]
  if (!a) return <>{b} {when}</>
  return <>{a}{a !== b && <small className="muted ops-other">{b ? `${b}, ${when}` : `Not ${when}`}</small>}</>
}

function Listing({ p, mode, contract }: { p: Program; mode: Mode; contract?: (typeof LAB)[number] }) {
  const [sel, setSel] = useState(0)
  const count = p.instructions.length
  const ins = p.instructions[Math.min(sel, count - 1)]
  const select = (n: number) => setSel(Math.min(count - 1, Math.max(0, n)))

  const classes = useMemo(() => {
    const m = new Map<string, number>()
    for (const i of p.instructions) m.set(opClass(i.op), (m.get(opClass(i.op)) ?? 0) + 1)
    return [...m].sort((a, b) => b[1] - a[1])
  }, [p])
  const found = useMemo(() => new Map(p.instructions.filter((i) => i.op === 'PUSH4' && p.selectors.has(i.data!)).map((i) => [i.data!, i.index] as const).reverse()), [p])

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') select(sel + 1)
    else if (e.key === 'ArrowUp') select(sel - 1)
    else if (e.key === 'PageDown') select(sel + 20)
    else if (e.key === 'PageUp') select(sel - 20)
    else if (e.key === 'Home') select(0)
    else if (e.key === 'End') select(count - 1)
    else if (e.key === 'Enter') { const t = ins && target(p, ins); if (t) select(t.index) }
    else return
    e.preventDefault()
  }

  const source = contract && (mode === 'runtime' ? contract : mode === 'creation' ? creationCode(contract) : undefined)
  const { now, other, when } = useMemo(sides, [])
  const key = mode === 'creation' ? 'init' : 'code'
  const limit = holds(key, now)!, otherLimit = holds(key, other)!
  const over = p.bytes > limit
  const cost = (u: Upgrade) => int(storing(p.bytes, u)[0])
  return (
    <>
      <div className="ops-size">
        <span><strong>{int(p.bytes)}</strong> of {int(limit)} bytes ({((p.bytes / limit) * 100).toFixed(1)}% of the {mode === 'creation' ? 'init code' : 'deployed code'} limit)</span>
        <div className="ops-meter"><Meter label="Code size against the limit" value={p.bytes / limit} tone={over ? 'critical' : p.bytes > limit * 0.85 ? 'warning' : undefined} /></div>
        {over && <Badge tone="critical">{p.bytes <= otherLimit ? `Too large to deploy before ${other.name}` : 'Too large to deploy'}</Badge>}
        {otherLimit !== limit && <span className="muted">The limit is {int(otherLimit)} {when}</span>}
        {mode === 'runtime' && <span className="muted" title={`Gas for storing the code when it is deployed, and ${when}`}>{cost(now)} gas to store{cost(other) !== cost(now) && `, ${cost(other)} ${when.split(',')[0]}`}</span>}
        <span className="muted">{int(count)} instructions</span>
        <span className="muted">{p.metadata ? `${p.metadata.bytes} bytes of metadata${p.metadata.solc ? `, solc ${p.metadata.solc}` : ''}, not decoded` : 'No metadata trailer'}</span>
      </div>
      <div className="ops-main">
        <div className="ops-list fill">
          <div className="ops-row ops-head"><span>pc</span><span>Instruction</span><span>Note</span><span className="ops-stack">Stack effect</span></div>
          <div className="grow ops-keys" tabIndex={0} onKeyDown={onKey} role="group" aria-label="Disassembly. Arrow keys select, Enter follows a jump.">
            <VirtualList
              className="ops-v" label="Instructions" count={count} follow={sel}
              row={(n) => {
                const i = p.instructions[n]
                const t = target(p, i)
                const known = i.op === 'PUSH4' ? p.selectors.get(i.data!) : undefined
                return (
                  <div key={n} className={cx('ops-row', n === sel && 'on')} style={{ height: ROW }} aria-current={n === sel} onClick={() => select(n)} title={i.info?.doc}>
                    <span className="dbg-pc">{i.pc}</span>
                    <span className="ellipsis"><b className={`dbg-c-${opClass(i.op)}`}>{i.op}</b>{i.data && <em>{i.items?.join(' ') ?? i.data}</em>}</span>
                    <span className="ellipsis">
                      {known && <span className="ops-sel">{known.kind === 'error' ? 'error ' : ''}{known.signature}</span>}
                      {t && <button type="button" tabIndex={-1} className="dbg-link" onClick={(e) => { e.stopPropagation(); select(t.index) }}>{t.jumps ? 'jumps to' : 'label'} {t.pc}</button>}
                    </span>
                    <span className="ops-stack ellipsis">{i.info && (i.info.inputs.length || i.info.outputs.length) ? `${i.info.inputs.join(' ') || '·'} → ${i.info.outputs.join(' ') || '·'}` : ''}</span>
                  </div>
                )
              }}
            />
          </div>
        </div>
        <div className="ops-detail fill">
          {ins ? (
            <>
              <div className="ops-doc">
                <h3 className="mono">{ins.op} <span className="muted">at pc {ins.pc} (0x{ins.pc.toString(16)})</span></h3>
                <p>{ins.info?.doc ?? (ins.op.startsWith('INVALID_') ? 'The next byte may not follow this instruction, so it is not valid and aborts if executed. The byte is an instruction of its own.' : 'Not an assigned opcode. If executed it aborts; it is usually data embedded after the code.')}</p>
                {ins.info && <KV rows={[
                  ['Takes (top first)', ins.info.inputs.join(', ') || 'nothing'],
                  ['Puts back', ins.info.outputs.join(', ') || 'nothing'],
                  ['Base gas', <Price key="p" op={ins.op} />],
                  ...(ins.items ? [[ins.items.length > 1 ? 'Stack items' : 'Stack item', ins.op === 'DUPN' ? ins.items[0] : ins.op === 'SWAPN' ? `1 and ${ins.items[0] + 1}` : `${ins.items[0] + 1} and ${ins.items[1] + 1}`] as [string, ReactNode]] : []),
                  ...(ins.data && !ins.items ? [['Immediate', `${ins.data} = ${BigInt(ins.data.padEnd(3, '0'))}`] as [string, string]] : []),
                ]} />}
              </div>
              <div className="grow ops-src">
                {source
                  ? <SourcePane contract={source} pc={ins.pc} missing="" />
                  : <p className="dbg-none">{mode === 'hex' ? 'Pasted bytecode has no source map.' : 'There is no source map for this creation code.'}</p>}
              </div>
            </>
          ) : <Empty title="No instructions" />}
        </div>
      </div>
      <div className="cols ops-below">
        <section className="section">
          <header><h3>Instructions by category</h3></header>
          <BarChart format={int} rows={classes.map(([k, v]) => ({ label: k, values: [{ value: v, slot: 0 }] }))} />
        </section>
        {p.selectors.size > 0 && (
          <section className="section">
            <header><h3>ABI selectors</h3><span className="muted">{found.size} of {p.selectors.size} found as PUSH4</span></header>
            <table className="table ops-selectors">
              <thead><tr><th>Selector</th><th>Signature</th><th>First use</th></tr></thead>
              <tbody>
                {[...p.selectors].map(([selector, s]) => {
                  const at = found.get(selector as `0x${string}`)
                  return (
                    <tr key={selector}>
                      <td className="mono">{selector}</td>
                      <td className="mono">{s.kind === 'error' ? 'error ' : ''}{s.signature}</td>
                      <td>{at === undefined ? <span className="muted">not pushed</span> : <button type="button" className="dbg-link" onClick={() => select(at)}>pc {p.instructions[at].pc}</button>}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </section>
        )}
      </div>
    </>
  )
}
