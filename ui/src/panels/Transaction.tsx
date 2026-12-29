import { useState } from 'react'
import type { Hex } from 'viem'
import { call } from '../backend'
import { useLabels } from '../components/labels'
import { Badge, Button, CalledName, Empty, ErrorBox, Hash, Input, NeedsNode, Stat, Stats, Tabs } from '../components/ui'
import { eth, int } from '../lib/format'
import { debug, openTx, toast, useStore } from '../store'
import { gwei } from './chain-detail'
import { addToCompare } from './cmp-state'
import { decodedCall, latestTx, revertReason, useTx, type TxData } from './tx-data'
import { Lifecycle } from './tx-lifecycle'
import { Replay } from './tx-replay'
import { StateChanges } from './tx-state'
import { Calls, Events, RawJson, TraceMissing } from './tx-views'
import './Transaction.css'

type Tab = 'lifecycle' | 'calls' | 'events' | 'state' | 'raw'

export default function Transaction() {
  const running = useStore((s) => s.node.running)
  const selected = useStore((s) => s.selectedTx)
  const { data, error } = useTx(running ? selected : null)
  const [text, setText] = useState('')
  const [tab, setTab] = useState<Tab>('lifecycle')

  if (!running) return <NeedsNode why="Start a local chain to send and inspect transactions." onStart={() => call('anvil.start', {})} />
  const open = () => {
    const h = text.trim()
    if (!/^0x[0-9a-f]{64}$/i.test(h)) return toast('error', 'A transaction hash is 0x followed by 64 hex digits.')
    openTx(h as Hex)
    setText('')
  }
  const latest = async () => {
    const h = await latestTx()
    if (h) openTx(h)
    else toast('info', 'No transactions in recent blocks. Deploy or call a contract first.')
  }
  return (
    <div className="fill">
      <form className="toolbar tx-find" onSubmit={(e) => { e.preventDefault(); open() }}>
        <Input mono aria-label="Transaction hash" placeholder="Paste a transaction hash" value={text} onValue={setText} />
        <Button small type="submit" disabled={!text.trim()}>Open</Button>
        <Button small kind="ghost" onClick={latest}>Latest</Button>
      </form>
      <div className="grow">
        {!selected ? (
          <Empty icon="search" title="No transaction selected">
            <p>Pick one in Blocks, paste a hash above, or start with the most recent.</p>
            <Button kind="primary" onClick={latest}>Open latest transaction</Button>
          </Empty>
        ) : error ? (
          <div className="pad"><ErrorBox error={error} /></div>
        ) : !data ? (
          <Empty title="Loading transaction…" />
        ) : (
          <Loaded key={data.tx.hash} data={data} tab={tab} setTab={setTab} />
        )}
      </div>
    </div>
  )
}

function Loaded({ data, tab, setTab }: { data: TxData; tab: Tab; setTab: (t: Tab) => void }) {
  const { tx, receipt } = data
  const labels = useLabels()
  useStore((s) => s.contracts)
  const [replay, setReplay] = useState(false)
  const decoded = decodedCall(tx, labels)
  const reason = revertReason(data, labels)
  const failed = receipt?.status === '0x0'
  const fn = !tx.to ? 'Contract creation' : tx.input === '0x' ? 'ETH transfer' : decoded ? <CalledName to={tx.to} call={decoded} labels={labels} /> : `Unknown ${tx.input.slice(0, 10)}`
  return (
    <>
      <header className="tx-head">
        <div className="row">
          <Badge tone={!receipt ? 'warning' : failed ? 'critical' : 'good'}>{!receipt ? 'Pending' : failed ? 'Reverted' : 'Success'}</Badge>
          <b className="mono">{fn}</b>
          <Hash value={tx.hash} />
          <span className="spacer" />
          <Button small icon="play" disabled={!receipt} onClick={() => debug({ kind: 'tx', hash: tx.hash })}>Debug opcodes</Button>
          <Button small disabled={!receipt} title="Put this transaction side by side with another run" onClick={() => addToCompare({ kind: 'tx', hash: tx.hash })}>Compare</Button>
          <Button small onClick={() => setReplay(true)}>Replay with changes</Button>
        </div>
        <div className="row">
          <Hash value={tx.from} /><span className="muted" aria-label="to">→</span>
          {tx.to ? <Hash value={tx.to} /> : <><span className="muted">creates</span><Hash value={receipt?.contractAddress} /></>}
        </div>
        <Stats>
          <Stat label="Value" value={eth(tx.value)} />
          <Stat label={receipt ? 'Gas used' : 'Gas limit'} value={int(receipt?.gasUsed ?? tx.gas)} sub={receipt && `of ${int(tx.gas)}`} />
          {receipt && <Stat label="Gas price" value={gwei(receipt.effectiveGasPrice)} />}
          {receipt && <Stat label="Fee" value={eth(BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice), 8)} />}
          <Stat label="Block" value={receipt ? int(receipt.blockNumber) : '—'} />
        </Stats>
        {reason && <ErrorBox error={`Revert reason: ${reason}`} />}
        {receipt && data.traceError && <TraceMissing error={data.traceError} />}
      </header>
      <div className="tx-tabs">
        <Tabs value={tab} onValue={setTab} tabs={[{ id: 'lifecycle', label: 'Lifecycle' }, { id: 'calls', label: 'Calls' }, { id: 'events', label: 'Events', count: receipt?.logs.length }, { id: 'state', label: 'State' }, { id: 'raw', label: 'Raw' }]} />
      </div>
      {tab === 'lifecycle' && <Lifecycle data={data} />}
      {tab === 'calls' && <Calls data={data} />}
      {tab === 'events' && <Events data={data} />}
      {tab === 'state' && <StateChanges data={data} />}
      {tab === 'raw' && <RawJson data={data} />}
      {replay && <Replay data={data} onClose={() => setReplay(false)} />}
    </>
  )
}
