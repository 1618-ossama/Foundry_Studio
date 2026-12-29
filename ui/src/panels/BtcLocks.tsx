import { useEffect, useState } from 'react'
import { Badge, Button, Empty, ErrorBox, Note, Section, Spacer, Tabs, Toolbar } from '../components/ui'
import { int } from '../lib/format'
import { openPanel } from '../store'
import { btc } from './bitcoin-model'
import { mineBlocks, refresh, start, useBitcoin } from './bitcoin-state'
import { inspect } from './btc-script'
import { bytesToHex } from '@noble/curves/abstract/utils'
import { AGE, keysFrom, scripts, WAYS, type Kind, type Way } from './btc-locks-conditions'
import { attempt, coinText, createCoin, FEE, inWords, load, measure, plannedLock, send, useLocks } from './btc-locks-state'
import './BtcLocks.css'

const LOCKS: { id: Kind; label: string; title: string; text: string[] }[] = [
  { id: 'multi', label: '2 of 3', title: 'Two signatures of three', text: [
    'Alice, Bob and the miner each have a key. Any two of them can spend the coin together. One alone cannot.',
    'People use this so that one lost key does not lose the coins, and one stolen key does not give them away. The coin only holds the hash of the script (P2WSH). The script is shown when the coin is spent.',
  ] },
  { id: 'cltv', label: 'Block height', title: 'Not before a block', text: [
    "Only Alice's key can spend the coin, and not before the chain reaches a given height.",
    'The script uses OP_CHECKLOCKTIMEVERIFY. The script does not look at the chain. It checks the lock time written in the transaction, and nodes refuse a transaction before its lock time.',
  ] },
  { id: 'csv', label: 'Age', title: 'Not until the coin has an age', text: [
    `Only Bob's key can spend the coin, and only when it has ${AGE} confirmations. The wait starts when the coin gets into a block, on whatever day that is.`,
    'The script uses OP_CHECKSEQUENCEVERIFY. It checks the sequence number of the input, which says how old the coin must be.',
  ] },
  { id: 'htlc', label: 'Secret or timeout', title: 'A secret, or a timeout', text: [
    'Bob can take the coin by showing a secret. If Bob does not, Alice gets it back after a block height.',
    'This is a hash lock with a refund path. Payment channels and swaps between two chains are built from it: when Bob spends the coin, the secret is on the chain for others to read and use in the matching payment.',
  ] },
  { id: 'tap', label: 'Taproot', title: 'One key, or one of two scripts', text: [
    'A Taproot coin holds one public key. The key was made from Alice\'s key and a hash of two scripts. So there are three ways to spend: a signature of Alice alone, or one of the two scripts.',
    'A script that is not used stays unknown to everybody else. When the key alone is used, nobody can tell that there were scripts.',
  ] },
]

export default function BtcLocks() {
  const b = useBitcoin(), locks = useLocks()
  const [kind, setKind] = useState<Kind>('multi')
  const running = !!b.status?.running
  useEffect(() => { if (!useBitcoin.getState().status) void refresh() }, [])
  useEffect(() => { if (running && b.height > 0) void load() }, [running, b.height, b.waiting])
  if (!running) return (
    <div className="pad stack">
      {b.error && <ErrorBox error={b.error.message} detail={b.error.detail} />}
      <Empty icon="coin" title="Locks need your Bitcoin chain">
        <p>Here you lock a coin with a condition, and then try to spend it. It needs Bitcoin Core running on a chain of its own.</p>
        {b.status?.path ? <Button kind="primary" icon="play" disabled={!!b.busy} onClick={() => start()}>Start Bitcoin Core</Button>
          : <Button onClick={() => openPanel('bitcoin')}>Open the Bitcoin panel</Button>}
        {b.busy && <p role="status"><span className="spinner" /> {b.busy}…</p>}
      </Empty>
    </div>
  )
  const lock = LOCKS.find((l) => l.id === kind)!, coin = locks.saved?.coins[kind], status = locks.status[kind]
  return (
    <>
      <Toolbar>
        <Button icon="layers" disabled={!!b.busy} onClick={() => mineBlocks(1)}>Mine a block</Button>
        <span className="muted">Newest block: {int(b.height)}</span>
        <Spacer />
        {b.busy && <span className="muted" role="status"><span className="spinner" /> {b.busy}…</span>}
      </Toolbar>
      <div className="pad stack locks">
        <Tabs value={kind} onValue={setKind} tabs={LOCKS.map((l) => ({ id: l.id, label: l.label }))} />
        {b.error && <ErrorBox error={b.error.message} detail={b.error.detail} />}
        {locks.error && <ErrorBox error={locks.error} />}
        <h2>{lock.title}</h2>
        {lock.text.map((t) => <p key={t} className="locks-text">{t}</p>)}
        {locks.saved && <>
          <Scripts kind={kind} seed={locks.saved.seed} lock={coin?.lock ?? plannedLock(b.height)} />
          <Section title="The coin">
            {coin && <p className="mono locks-coin">{coinText(coin)}</p>}
            {coin && status && <p role="status" aria-label="State of the coin">{status.state === 'unspent' ? <><Badge tone="good">Unspent</Badge> It has {int(status.confirmations)} {status.confirmations === 1 ? 'confirmation' : 'confirmations'}.</>
              : status.state === 'waiting' ? <><Badge>Being spent</Badge> A transaction that spends it is waiting for a block.</>
                : <><Badge>Spent</Badge> Make a new coin to try the other ways.</>}</p>}
            <div className="row">
              <Button kind={coin && status?.state !== 'spent' ? undefined : 'primary'} disabled={!!b.busy} onClick={() => createCoin(kind)}>{coin ? 'Make a new coin' : 'Create the coin'}</Button>
              <span className="muted">Alice's wallet pays 0.01 BTC into it, and one block is mined.</span>
            </div>
            {coin && <Wait kind={kind} lock={coin.lock} confirmations={status?.state === 'unspent' ? status.confirmations : undefined} />}
          </Section>
          {coin && <Section title="Ways to try">
            <p className="muted">Each one is a real transaction, signed now. Before you try it, decide what the node will answer. Trying spends nothing. Only sending uses up the coin. The fee is {int(FEE)} satoshi.</p>
            <ol className="locks-ways">{WAYS[kind].map((w) => <WayRow key={w.id} kind={kind} way={w} />)}</ol>
          </Section>}
          {coin && kind === 'tap' && <Compare />}
          <p className="muted">The keys that sign here are made in this page, for this chain only, and are not the keys of the three wallets. A spent coin goes to a wallet.</p>
        </>}
      </div>
    </>
  )
}

function Scripts({ kind, seed, lock }: { kind: Kind; seed: string; lock: number }) {
  const keys = keysFrom(seed), all = scripts(kind, keys, lock)
  return (
    <Section title={kind === 'tap' ? 'The key and the two scripts' : 'The script'}>
      {kind === 'tap' && <p className="muted">Internal key: Alice's, <code>{bytesToHex(keys.x.Alice).slice(0, 16)}…</code></p>}
      {all.map((parts, i) => (
        <div key={i}>
          {all.length > 1 && <h4>Leaf {i + 1}</h4>}
          <ol className="locks-script" aria-label={all.length > 1 ? `Leaf ${i + 1}` : 'Script'}>
            {parts.map((p, j) => <li key={j}><code>{p.text}</code><span className="muted">{p.note}</span></li>)}
          </ol>
        </div>
      ))}
    </Section>
  )
}

/** For the conditions that need blocks: how many are still missing, and a way to mine them. */
function Wait({ kind, lock, confirmations }: { kind: Kind; lock: number; confirmations?: number }) {
  const { height, busy } = useBitcoin()
  const left = kind === 'cltv' || kind === 'htlc' ? lock - height : kind === 'csv' && confirmations !== undefined ? AGE - confirmations : null
  if (left === null) return null
  return (
    <div className="row">
      <span>{left > 0 ? `${kind === 'csv' ? 'The age' : `Height ${int(lock)}`} is reached after ${left} more ${left === 1 ? 'block' : 'blocks'}.` : kind === 'csv' ? 'The coin is old enough.' : `The chain has reached height ${int(lock)}.`}</span>
      {left > 0 && <Button small disabled={!!busy} onClick={() => mineBlocks(left)}>Mine {left} {left === 1 ? 'block' : 'blocks'}</Button>}
    </div>
  )
}

function WayRow({ kind, way }: { kind: Kind; way: Way }) {
  const r = useLocks((s) => s.results[`${kind}:${way.id}`]), height = useBitcoin((s) => s.height), busy = useBitcoin((s) => !!s.busy)
  return (
    <li data-way={way.id}>
      <div className="locks-way"><div><b>{way.title}</b><p className="muted">{way.text}</p></div>
        <Button disabled={busy} onClick={() => attempt(kind, way)}>Try</Button></div>
      {r && <div className="stack locks-result">
        {r.sent ? <p><Badge tone="good">Sent</Badge> {r.tx.txid.slice(0, 16)}… {height > r.height ? 'is in a block.' : 'is waiting for a block.'}</p>
          : <p role="status" aria-label="Answer of the node"><Badge tone={r.ok ? 'good' : 'critical'}>{r.ok ? 'Accepted' : 'Refused'}</Badge> {r.ok ? `The node would take it: it pays ${btc(r.tx.vout[0].value * 1e8)} BTC to ${way.to}.` : inWords(r.reason ?? '', way)}</p>}
        {!r.ok && r.reason && <p className="muted">Bitcoin Core: <code>{r.reason}</code></p>}
        {!r.sent && r.height !== height && <p className="muted">Asked at block {int(r.height)}. The chain has changed since: try again.</p>}
        <details>
          <summary>Witness: {r.items.length} {r.items.length === 1 ? 'item' : 'items'}, {r.witnessBytes} bytes. Transaction: {r.tx.vsize} vbytes, lock time {r.tx.locktime}, version {r.tx.version}, sequence {r.tx.vin[0].sequence > 0xffff ? `0x${r.tx.vin[0].sequence.toString(16)}` : r.tx.vin[0].sequence}.</summary>
          <ol className="locks-witness">{r.items.map((i, n) => <li key={n}><span>{i.what}</span><code>{bytesToHex(i.data) || '(empty)'}</code></li>)}</ol>
        </details>
        <div className="row">
          {r.ok && !r.sent && <Button small kind="primary" disabled={busy} onClick={() => send(kind, way)}>Send</Button>}
          {r.sent && height === r.height && <Button small disabled={busy} onClick={() => mineBlocks(1)}>Mine a block</Button>}
          <Button small icon="stepOver" onClick={() => inspect(r.tx, 0)}>Step through its script</Button>
          {!r.ok && /final/.test(r.reason ?? '') && <span className="muted">The stepper checks the script only. It does not see how far the chain is.</span>}
        </div>
      </div>}
    </li>
  )
}

const SHOWS: Record<string, string> = {
  key: 'One signature. Nobody learns that there were scripts.',
  secret: "Leaf 1, the secret, Bob's signature, Alice's internal key and the hash of leaf 2. Leaf 2 itself stays unknown.",
  pair: "Leaf 2, two signatures, Alice's internal key and the hash of leaf 1. Leaf 1 and its secret hash stay unknown.",
}
function Compare() {
  const { sizes, saved } = useLocks()
  const txid = saved?.coins.tap?.txid
  useEffect(() => { void measure() }, [txid])
  if (!sizes.length) return null
  return (
    <Section title="What each way shows, and what it weighs">
      <div className="locks-scroll"><table className="table" aria-label="The three ways compared">
        <thead><tr><th>Way</th><th>Witness items</th><th>Witness bytes</th><th>vbytes</th><th>What becomes public</th></tr></thead>
        <tbody>{sizes.map((s) => <tr key={s.id} data-size={s.id}><td>{s.id === 'key' ? 'Key alone' : s.id === 'secret' ? 'Leaf 1' : 'Leaf 2'}</td><td>{s.items}</td><td>{s.witnessBytes}</td><td>{s.vsize}</td><td>{SHOWS[s.id]}</td></tr>)}</tbody>
      </table></div>
      <Note>Measured on the three transactions, signed for this coin. Fees are paid per vbyte, so at the same rate the way with the fewest vbytes is the cheapest.</Note>
    </Section>
  )
}
