import { useEffect, type ReactNode } from 'react'
import type { Labels } from '../components/labels'
import { Badge, Button, Hash, KV } from '../components/ui'
import { decodeCall } from '../lib/abi'
import { identify } from '../lib/chain'
import { eth, int, short, time } from '../lib/format'
import { candidates } from '../plugins/registry'
import { openTx, useStore } from '../store'
import type { RpcBlock, RpcTx } from '../types'

export const gwei = (wei: string | bigint) => `${(Number(BigInt(wei)) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 4 })} gwei`

export function functionName(tx: RpcTx, labels: Labels) {
  if (!tx.to) return 'Contract creation'
  if (tx.input === '0x') return 'Transfer'
  return decodeCall(tx.input, candidates(tx.to, labels))?.name ?? tx.input.slice(0, 10)
}

export function BlockDetail({ block, parent, onParent }: { block: RpcBlock; parent?: RpcBlock; onParent?: () => void }) {
  const labels = useStore((s) => s.labels)
  useStore((s) => s.contracts)
  useEffect(() => {
    // Labels recognised contracts, which is what lets their calls be decoded.
    for (const t of block.transactions) if (t.to) void identify(t.to).catch(() => {})
  }, [block.hash])
  return (
    <div className="cols chain-detail">
      <KV rows={[
        ['Number', int(block.number)],
        ['Hash', <Hash key="h" value={block.hash} full />],
        ['Parent hash', <span key="p" className="stack chain-parent">
          <Hash value={block.parentHash} full label={false} />
          {parent && (
            <span className="row">
              <Badge tone={parent.hash === block.parentHash ? 'good' : 'critical'}>{parent.hash === block.parentHash ? 'Matches' : 'Does not match'} hash of block {int(parent.number)}</Badge>
              {onParent && <Button small kind="ghost" onClick={onParent}>Show parent</Button>}
            </span>
          )}
        </span>],
        ['Timestamp', time(block.timestamp)],
        ['Gas used', block.blockAccessListHash
          ? <span key="g">{int(block.gasUsed)} of {int(block.gasLimit)}<small className="muted chain-gas-note">The larger of two counts: gas for what ran, and gas for new state. Its transactions pay for both.</small></span>
          : `${int(block.gasUsed)} of ${int(block.gasLimit)}`],
        ['Base fee', block.baseFeePerGas ? gwei(block.baseFeePerGas) : '—'],
        ['Producer', <Hash key="m" value={block.miner} />],
        ['State root', <Hash key="s" value={block.stateRoot} label={false} />],
        ...(block.slotNumber ? [['Slot', int(block.slotNumber)] as [string, string]] : []),
        ...(block.blockAccessListHash ? [['Access list', <span key="a" title="Of all accounts and storage that the block read or changed, so that nodes can work on its transactions at the same time"><Hash value={block.blockAccessListHash} label={false} /></span>] as [string, ReactNode]] : []),
      ]} />
      {block.transactions.length ? (
        <div className="chain-scroll">
          <table className="table">
            <thead><tr><th>Transaction</th><th>From</th><th>To</th><th>Function</th><th className="num">Value</th></tr></thead>
            <tbody>
              {block.transactions.map((t) => (
                <tr key={t.hash} className="clickable" onClick={() => openTx(t.hash)}>
                  <td><button type="button" className="hash" title={t.hash} onClick={(e) => { e.stopPropagation(); openTx(t.hash) }}>{short(t.hash)}</button></td>
                  <td><Hash value={t.from} /></td>
                  <td>{t.to ? <Hash value={t.to} /> : <span className="muted">new contract</span>}</td>
                  <td className="mono">{functionName(t, labels)}</td>
                  <td className="num nowrap">{eth(t.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="muted">No transactions in this block.</p>}
    </div>
  )
}
