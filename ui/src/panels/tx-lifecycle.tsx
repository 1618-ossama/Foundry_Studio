import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Labels } from '../components/labels'
import { Graph, type GNode } from '../components/Graph'
import { Button, cx, Hash, KV } from '../components/ui'
import { eth, int, short } from '../lib/format'
import { useStore } from '../store'
import { gwei } from './chain-detail'
import { decodedCall, framesOf, revertReason, type TxData } from './tx-data'

const TYPES: Record<number, string> = { 0: 'legacy', 1: 'access list (EIP-2930)', 2: 'fee market (EIP-1559)', 3: 'blob (EIP-4844)', 4: 'set code (EIP-7702)' }
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

interface Stage { id: string; title: string; summary: string; tone?: GNode['tone']; text: string; rows: [ReactNode, ReactNode][] }

export function changedSlots(diff: NonNullable<TxData['diff']>, address: string) {
  const pre = diff.pre[address as `0x${string}`]?.storage ?? {}
  const post = diff.post[address as `0x${string}`]?.storage ?? {}
  return [...new Set([...Object.keys(pre), ...Object.keys(post)])] as `0x${string}`[]
}

function stages(d: TxData, labels: Labels): Stage[] {
  const { tx, receipt, block, root, diff } = d
  const call = decodedCall(tx, labels)
  const type = Number(tx.type)
  const price = BigInt(receipt?.effectiveGasPrice ?? 0)
  const base = BigInt(block?.baseFeePerGas ?? 0)
  const used = BigInt(receipt?.gasUsed ?? 0)
  const failed = receipt?.status === '0x0'
  const accounts = diff ? [...new Set([...Object.keys(diff.pre), ...Object.keys(diff.post)])] : []
  const slots = diff ? accounts.reduce((n, a) => n + changedSlots(diff, a).length, 0) : 0
  const calls = root ? framesOf(root).length : 0
  const fn = !tx.to ? 'Deploy contract' : tx.input === '0x' ? 'Send ETH' : call ? `${call.name}()` : tx.input.slice(0, 10)
  const out: Stage[] = [
    {
      id: 'created', title: 'Created', summary: fn,
      text: 'The sender describes what they want: a destination, an amount, a gas limit and calldata. With no destination, the calldata is init code that creates a contract.',
      rows: [
        ['From', <Hash key="f" value={tx.from} full />],
        ['To', tx.to ? <Hash key="t" value={tx.to} full /> : 'none (contract creation)'],
        ['Value', eth(tx.value)],
        ['Gas limit', int(tx.gas)],
        ['Calldata', <span key="d" className="mono">{int((tx.input.length - 2) / 2)} bytes {tx.input.length > 2 && (tx.input.length > 74 ? `${tx.input.slice(0, 74)}…` : tx.input)}</span>],
        ...(call?.args.map((a): [ReactNode, ReactNode] => [`${a.name} (${a.type})`, <span key={a.name} className="mono">{a.value}</span>]) ?? []),
      ],
    },
    {
      id: 'signed', title: 'Signed', summary: `type ${type}, nonce ${Number(tx.nonce)}`,
      text: 'The fields are hashed and signed with the sender’s private key. No "from" is transmitted: every node recovers the public key from r, s, the parity bit and that hash, and the sender is the last 20 bytes of the key’s keccak256. On a local Anvil the node holds the unlocked key and signs for you.',
      rows: [
        ['Type', `${type}: ${TYPES[type] ?? 'unknown'}`],
        ['Nonce', Number(tx.nonce)],
        ['r', <span key="r" className="mono">{tx.r ?? '—'}</span>],
        ['s', <span key="s" className="mono">{tx.s ?? '—'}</span>],
        tx.yParity !== undefined ? ['yParity', Number(tx.yParity)] : ['v', tx.v ? Number(tx.v) : '—'],
        ['Recovered sender', <Hash key="f" value={tx.from} full />],
      ],
    },
    {
      id: 'pool', title: 'Pool', summary: receipt ? 'accepted' : 'waiting', tone: receipt ? undefined : 'yellow',
      text: 'A node checks signature, nonce and balance, then holds the transaction until a block producer picks it. A local Anvil automines: it puts each transaction in its own block immediately, so there is no real waiting or fee competition here.',
      rows: [
        ...(tx.maxFeePerGas ? ([['Max fee per gas', gwei(tx.maxFeePerGas)], ['Max priority fee', gwei(tx.maxPriorityFeePerGas ?? '0x0')]] as [ReactNode, ReactNode][]) : ([['Gas price', tx.gasPrice ? gwei(tx.gasPrice) : '—']] as [ReactNode, ReactNode][])),
        ['Status', receipt ? 'Left the pool when it was mined' : 'Pending: mine a block from the Node panel'],
      ],
    },
  ]
  if (!receipt) return out
  out.push(
    {
      id: 'included', title: 'Included', summary: `block ${int(receipt.blockNumber)}`,
      text: 'The producer orders it into a block. Of the price paid per gas, the block’s base fee is burned and the rest is the tip that goes to the producer.',
      rows: [
        ['Block', int(receipt.blockNumber)],
        ['Block hash', <Hash key="h" value={receipt.blockHash} full />],
        ['Index in block', Number(tx.transactionIndex)],
        ['Price per gas', gwei(price)],
        ['Base fee (burned)', `${gwei(base)} × ${int(used)} = ${eth(base * used, 8)}`],
        ['Tip (to producer)', `${gwei(price - base)} × ${int(used)} = ${eth((price - base) * used, 8)}`],
        ['Total fee', eth(price * used, 8)],
      ],
    },
    {
      id: 'executed', title: 'Executed', summary: failed ? 'reverted' : `${int(used)} gas`, tone: failed ? 'critical' : 'good',
      text: failed
        ? 'The EVM ran and the outermost call reverted. Every state change it made is undone, but the nonce still advances and the gas used is still paid for.'
        : 'The EVM runs the code, spending gas for each operation. Unused gas is not charged.',
      rows: [
        ['Status', failed ? 'Reverted' : 'Success'],
        ...(failed ? ([['Reason', revertReason(d, labels) ?? 'Unavailable without debug tracing']] as [ReactNode, ReactNode][]) : []),
        ['Gas used', `${int(used)} of ${int(tx.gas)} limit`],
        ['Call frames', root ? calls : 'Unavailable without debug tracing'],
        ...(receipt.contractAddress ? ([['Created contract', <Hash key="c" value={receipt.contractAddress} full />]] as [ReactNode, ReactNode][]) : []),
      ],
    },
    {
      id: 'events', title: 'Events', summary: plural(receipt.logs.length, 'log'), tone: receipt.logs.length ? undefined : 'muted',
      text: failed ? 'A reverted transaction keeps no logs.' : 'Logs are recorded in the receipt for off-chain readers. Contracts cannot read them back.',
      rows: receipt.logs.length ? receipt.logs.map((l, i): [ReactNode, ReactNode] => [`Log ${i}`, <span key={i}><Hash value={l.address} /> <span className="mono">{short(l.topics[0], 6)}</span></span>]) : [['Logs', 'None']],
    },
    {
      id: 'state', title: 'State changes', summary: diff ? `${plural(accounts.length, 'account')}, ${plural(slots, 'slot')}` : 'unavailable', tone: diff ? undefined : 'muted',
      text: 'What remains in the world state after the block: balances, nonces, code and storage. The State tab shows each value before and after.',
      rows: diff ? accounts.map((a): [ReactNode, ReactNode] => [<Hash key={a} value={a} />, plural(changedSlots(diff, a).length, 'changed storage slot')]) : [['State diff', d.traceError ?? 'Unavailable']],
    },
  )
  return out
}

export function Lifecycle({ data }: { data: TxData }) {
  const labels = useStore((s) => s.labels)
  const list = stages(data, labels)
  const [selected, setSelected] = useState('created')
  const [playing, setPlaying] = useState(false)
  const [width, setWidth] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const at = Math.max(0, list.findIndex((s) => s.id === selected))
  const stage = list[at]

  useEffect(() => {
    const o = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width / 40) * 40))
    o.observe(box.current!)
    return () => o.disconnect()
  }, [])
  useEffect(() => {
    if (!playing) return
    if (at === list.length - 1) return setPlaying(false)
    const t = setTimeout(() => setSelected(list[at + 1].id), 1400)
    return () => clearTimeout(t)
  }, [playing, at, list.length])

  const narrow = width > 0 && width < 720
  return (
    <div className="tx-life" ref={box}>
      <div className="row">
        <Button small icon={playing ? 'stop' : 'play'} onClick={() => { if (!playing && at === list.length - 1) setSelected(list[0].id); setPlaying(!playing) }}>{playing ? 'Stop' : 'Play'}</Button>
        <span className="muted">Step {at + 1} of {list.length}. Select a stage to see its data.</span>
      </div>
      {/* Seven stages cannot be read at phone-like widths, so narrow docks get the list alone. */}
      {!narrow && (
        <div className="tx-graph">
          {width > 0 && (
            <Graph direction="LR" selected={stage.id}
              nodes={list.map((s) => ({ id: s.id, title: s.title, lines: [s.summary], tone: s.tone, width: 140 }))}
              edges={list.slice(1).map((s, i) => ({ from: list[i].id, to: s.id, active: i < at }))}
              onSelect={(id) => { if (id) { setPlaying(false); setSelected(id) } }} />
          )}
        </div>
      )}
      {/* The graph is mouse-driven; these give the keyboard the same choice. */}
      <div className={cx('tx-steps', narrow && 'list-view')} role="group" aria-label="Lifecycle stage">
        {list.map((s) => (
          <button key={s.id} type="button" aria-pressed={s.id === stage.id} onClick={() => { setPlaying(false); setSelected(s.id) }}>
            {s.title}{narrow && <span className={s.tone === 'critical' ? 'bad' : 'muted'}>{s.summary}</span>}
          </button>
        ))}
      </div>
      <div className="cols tx-stage" aria-live="polite">
        <div className="stack"><h3>{stage.title}</h3><p className="muted">{stage.text}</p></div>
        <KV rows={stage.rows} />
      </div>
    </div>
  )
}
