import { useEffect, useState } from 'react'
import { call, isTauri, pickDirectory } from '../backend'
import { Graph } from '../components/Graph'
import { Badge, Button, Empty, ErrorBox, Field, Input, Note, Section, Spacer, Stat, Stats, Toolbar } from '../components/ui'
import { int } from '../lib/format'
import { openPanel, toast } from '../store'
import { btc, feeOf, flow, rate, signalsReplacement, type Tx } from './bitcoin-model'
import { inspect } from './btc-script'
import { ask, everyTx, mineBlocks, refresh, start, stop, undoBlock, useBitcoin, type Person } from './bitcoin-state'
import { replace } from './bitcoin-build'
import './Bitcoin.css'

/** What to show while there is no running node, or nothing. */
function Gate() {
  const { status, busy, error } = useBitcoin()
  useEffect(() => { if (!useBitcoin.getState().status) void refresh() }, [])
  const wrong = error && <ErrorBox error={error.message} detail={error.detail} />
  if (!status) return <div className="pad">{wrong ?? <Empty title="Looking for Bitcoin Core…" />}</div>
  if (!status.path) return <div className="pad"><Missing />{wrong}</div>
  return (
    <div className="pad stack btc-new">
      <h2>A Bitcoin chain of your own</h2>
      <p>This runs Bitcoin Core {status.version} on this computer, in the mode made for testing. It connects to nobody, and its coins are worth nothing. You decide when a block is found.</p>
      <p>Alice, Bob and a miner have a wallet each. Their data is in this app's folder, apart from any Bitcoin wallet you may have.</p>
      <div className="row">
        <Button kind="primary" icon="play" disabled={!!busy} onClick={() => start()}>{status.kept ? 'Continue the last chain' : 'Start'}</Button>
        {status.kept && <Button disabled={!!busy} onClick={() => start(true)}>Start a new chain</Button>}
        {busy && <span className="muted" role="status"><span className="spinner" /> {busy}…</span>}
      </div>
      {wrong}
    </div>
  )
}

function Missing() {
  const [dir, setDir] = useState('')
  const save = async (value: string) => {
    const settings = await call('store.get', { key: 'settings' })
    await call('store.set', { key: 'settings', value: { ...settings, bitcoinDir: value.trim() } })
    await refresh()
    if (!useBitcoin.getState().status?.path) toast('error', 'There is no bitcoind in that folder.')
  }
  return (
    <div className="stack btc-new">
      <h2>Bitcoin Core is needed</h2>
      <p>This part of the app works with the real Bitcoin Core, which is not included. Download it from <span className="mono">bitcoincore.org</span> and check its signatures as described there, or install it from your distribution. An unpacked archive is enough: choose its folder here.</p>
      <p>It will only be run for a private chain on this computer. Nothing is downloaded, and no real coins are involved.</p>
      <div className="row end">
        <Field label="Folder of Bitcoin Core"><Input mono value={dir} onValue={setDir} placeholder="/home/you/bitcoin-32.1" onKeyDown={(e) => e.key === 'Enter' && void save(dir)} /></Field>
        {isTauri && <Button icon="folder" onClick={async () => { const d = await pickDirectory('Folder of Bitcoin Core'); if (d) { setDir(d); await save(d) } }}>Browse</Button>}
        <Button kind="primary" disabled={!dir.trim()} onClick={() => save(dir)}>Use it</Button>
      </div>
      <div><Button icon="refresh" onClick={refresh}>Look again</Button></div>
    </div>
  )
}

const TONE: Record<string, 'blue' | 'aqua' | 'yellow'> = { Alice: 'blue', Bob: 'aqua', Miner: 'yellow' }
export default function Bitcoin() {
  const s = useBitcoin()
  const [picked, setPicked] = useState<string | null>(null)
  if (!s.status?.running) return <Gate />
  const txs = everyTx(s), graph = flow(txs, (a) => (a ? s.owners[a] || undefined : undefined))
  const tx = txs.find((t) => t.txid === picked?.split(':')[0])
  return (
    <>
      <Toolbar>
        <Button kind="primary" icon="layers" disabled={!!s.busy} onClick={() => mineBlocks(1)}>Mine a block</Button>
        <Button disabled={!!s.busy} onClick={() => mineBlocks(10)}>Mine 10</Button>
        <Button disabled={!!s.busy || s.height < 1} title="Its transactions go back to waiting" onClick={undoBlock}>Take back the last block</Button>
        <Button icon="edit" onClick={() => openPanel('btc-build')}>Build a transaction</Button>
        <Spacer />
        {s.busy && <span className="muted" role="status"><span className="spinner" /> {s.busy}…</span>}
        <Button icon="stop" disabled={!!s.busy} onClick={stop}>Stop</Button>
      </Toolbar>
      <div className="pad stack">
        {s.error && <ErrorBox error={s.error.message} detail={s.error.detail} />}
        <Stats><Stat label="Newest block" value={int(s.height)} /><Stat label="Waiting transactions" value={s.waiting.length} /><Stat label="Bitcoin Core" value={s.status.version ?? ''} sub="regtest, on its own" /></Stats>
        <div className="btc-people">{s.people.map((p) => <PersonCard key={p.name} p={p} />)}</div>
        <Section title="Coins and transactions">
          <p className="muted">There are no accounts on the chain, only coins. A transaction uses up whole coins and makes new ones. At the end of each line are the coins that nobody has spent yet.</p>
          {graph.nodes.length ? (
            <div className="btc-flow"><Graph selected={picked} onSelect={setPicked}
              nodes={graph.nodes.map((n) => ({ id: n.id, title: n.title, lines: n.lines, width: 160, tone: n.kind === 'coin' ? TONE[n.owner ?? ''] ?? 'muted' : n.waiting ? 'accent' : 'muted' }))}
              edges={graph.edges.map((e) => ({ from: e.from, to: e.to, label: e.label || undefined }))} /></div>
          ) : <Empty title="Only rewards so far">Build a transaction to see coins move.</Empty>}
          {tx && <Details t={tx} />}
        </Section>
        <Section title="Waiting for a block">
          {s.waiting.length ? <table className="table"><thead><tr><th>Transaction</th><th>Fee</th><th>Per vbyte</th><th>Size</th><th>May be replaced</th><th /></tr></thead>
            <tbody>{s.waiting.map((t) => <tr key={t.txid}><td className="mono">{t.txid.slice(0, 16)}…</td><td>{int(feeOf(t))} sat</td><td>{rate(feeOf(t), t.vsize).toFixed(1)} sat</td><td>{t.vsize} vB</td><td>{signalsReplacement(t) ? 'Says so' : 'Does not say'}</td><td><Button small onClick={() => replace(t)}>Pay more</Button></td></tr>)}</tbody></table>
            : <p className="muted">None. A miner would now find an empty block.</p>}
        </Section>
        <Section title="Blocks">
          <table className="table"><thead><tr><th>Height</th><th>Hash</th><th>Transactions</th><th>Reward and fees</th></tr></thead>
            <tbody>{s.blocks.map((b) => <tr key={b.hash}><td>{b.height}</td><td className="mono">{b.hash.slice(0, 24)}…</td><td>{b.nTx}</td><td>{b.tx[0]?.vout.length ? `${btc(b.tx[0].vout.reduce((n, o) => n + Math.round(o.value * 1e8), 0))} BTC` : ''}</td></tr>)}</tbody></table>
        </Section>
      </div>
    </>
  )
}

function PersonCard({ p }: { p: Person }) {
  const [address, setAddress] = useState<string>()
  const total = p.coins.filter((c) => !c.spentBy).reduce((n, c) => n + c.sats, 0), n = p.coins.filter((c) => !c.spentBy).length
  return (
    <div className="btc-person" data-person={p.name}>
      <b>{p.name}</b>
      <strong>{btc(total)} BTC</strong>
      <span className="muted">in {n} {n === 1 ? 'coin' : 'coins'}{p.immature > 0 && `; ${btc(p.immature)} more in young rewards`}</span>
      <div className="row"><Button small onClick={async () => setAddress(await ask<string>('getnewaddress', [], p.name))}>New address</Button></div>
      {address && <code className="learn-wrap">{address}</code>}
    </div>
  )
}

function Details({ t }: { t: Tx }) {
  const owners = useBitcoin((s) => s.owners), who = (a?: string) => (a && owners[a] ? <Badge>{owners[a]}</Badge> : null)
  return (
    <div className="stack">
      <div className="row"><b>Transaction</b> <code className="learn-wrap">{t.txid}</code></div>
      <table className="table">
        <thead><tr><th>Uses up</th><th>Makes</th></tr></thead>
        <tbody><tr>
          <td>{t.vin.map((i, n) => <div key={n} className="row">{i.coinbase !== undefined ? 'nothing: this is a reward' : <>{btc(Math.round((i.prevout?.value ?? 0) * 1e8))} BTC {who(i.prevout?.scriptPubKey.address)} <Button small icon="stepOver" onClick={() => inspect(t, n)}>Step through its script</Button></>}</div>)}</td>
          <td>{t.vout.map((o) => <div key={o.n} className="row">{btc(Math.round(o.value * 1e8))} BTC {who(o.scriptPubKey.address)} <span className="muted">{o.scriptPubKey.type}</span></div>)}</td>
        </tr></tbody>
      </table>
      {t.vin[0]?.coinbase === undefined && <Note>The difference, {int(feeOf(t))} satoshi, is the fee. It is not written anywhere: the miner takes what is left over.</Note>}
    </div>
  )
}
