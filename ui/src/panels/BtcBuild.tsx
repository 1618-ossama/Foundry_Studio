import { Badge, Button, Empty, ErrorBox, Field, Input, KV, Note, Section, Select, Toolbar } from '../components/ui'
import { int } from '../lib/format'
import { openPanel } from '../store'
import { begin, coinsOf, edit, make, send, sign, sums, test, useBuild } from './bitcoin-build'
import { btc, explain, key, parseBtc, rate } from './bitcoin-model'
import { mineBlocks, useBitcoin } from './bitcoin-state'
import './Bitcoin.css'

/** Roughly what a signed transaction with ordinary SegWit inputs and outputs takes, in virtual bytes. */
const size = (inputs: number, outputs: number) => Math.ceil(10.5 + 68 * inputs + 31 * outputs)

export default function BtcBuild() {
  const chain = useBitcoin(), b = useBuild()
  if (!chain.status?.running) return <Empty icon="coin" title="The Bitcoin chain is not running"><Button onClick={() => openPanel('bitcoin')}>Go to the chain</Button></Empty>
  const coins = coinsOf(b.from), s = sums(b), guess = size(b.picked.length || 1, b.outputs.length), names = chain.people.map((p) => p.name)
  const output = (i: number, p: Partial<(typeof b.outputs)[number]>) => edit({ outputs: b.outputs.map((o, j) => (j === i ? { ...o, ...p } : o)) })
  const change = () => {
    // Ten satoshi a byte, with the change counted as one more output.
    const rest = s.fee - size(b.picked.length, b.outputs.length + 1) * 10
    edit({ outputs: [...b.outputs, { to: b.from, amount: btc(Math.max(0, rest)) }] })
  }
  const known = (address: string) => chain.owners[address]
  return (
    <>
      <Toolbar>
        <Button icon="refresh" onClick={() => begin(b.from)}>Start over</Button>
        <Button icon="chain" onClick={() => openPanel('bitcoin')}>The chain</Button>
        {b.replaces && <Badge tone="info">Replaces {b.replaces.slice(0, 8)}</Badge>}
      </Toolbar>
      <div className="pad stack">
        <Section title="1. What it uses up">
          <div className="learn-narrow"><Field label="Who pays"><Select value={b.from} onValue={begin} options={names} /></Field></div>
          <p className="muted">Coins are spent whole. What you do not pay out again is the fee.</p>
          <div>
            {coins.map((c) => (
              <div key={key(c)} className="btc-coin">
                <input type="checkbox" aria-label={`Spend ${btc(c.sats)} BTC, ${key(c)}`} checked={b.picked.includes(key(c))} onChange={(e) => edit({ picked: e.target.checked ? [...b.picked, key(c)] : b.picked.filter((k) => k !== key(c)) })} />
                <b>{btc(c.sats)} BTC</b><span className="mono muted" title={key(c)}>{key(c)}</span>
                {c.spentBy ? <Badge tone="warning">Being spent</Badge> : <span className="muted">{c.confirmations ? `${int(c.confirmations)} ${c.confirmations === 1 ? 'block' : 'blocks'}` : 'waiting'}</span>}
              </div>
            ))}
            {!coins.length && <p className="muted">{b.from} has no coins.</p>}
          </div>
        </Section>

        <Section title="2. What it makes" actions={<div className="row"><Button small icon="plus" onClick={() => edit({ outputs: [...b.outputs, { to: names.find((n) => n !== b.from)!, amount: '0.1' }] })}>Output</Button><Button small disabled={!b.picked.length || s.fee <= 0} onClick={change}>Add change</Button></div>}>
          {b.outputs.map((o, i) => (
            <div key={i} className="btc-out">
              <Field label={`To (${i + 1})`}><Input mono list="btc-names" value={o.to} onValue={(to) => output(i, { to })} placeholder="A name or an address" title={known(o.to)} /></Field>
              <Field label="BTC"><Input mono value={o.amount} onValue={(amount) => output(i, { amount })} /></Field>
              <Button aria-label={`Remove output ${i + 1}`} icon="cross" onClick={() => edit({ outputs: b.outputs.filter((_, j) => j !== i) })} />
            </div>
          ))}
          <datalist id="btc-names">{names.map((n) => <option key={n} value={n} />)}</datalist>
          <div className="learn-narrow"><Field label="Lock time" hint="Empty: at once. A block number: not before it"><Input mono value={b.locktime} onValue={(locktime) => edit({ locktime })} /></Field></div>
          <KV rows={[['Goes in', `${btc(s.in)} BTC`], ['Comes out', `${btc(s.out)} BTC`], ['Fee', <span className={s.fee < 0 ? 'bad' : ''}>{int(s.fee)} sat, about {rate(s.fee, guess).toFixed(1)} per vbyte</span>]]} />
          {s.in > 0 && s.fee > 1_000_000 && <Note tone="warning">Everything that is left over goes to the miner. You probably want to add your change.</Note>}
        </Section>

        <Section title="3. Build, sign, send">
          {b.error && <ErrorBox error={b.error.message} detail={b.error.detail} />}
          <div className="row">
            <Button kind={b.unsigned ? undefined : 'primary'} disabled={!b.picked.length || b.outputs.some((o) => { try { return !parseBtc(o.amount) || !o.to.trim() } catch { return true } })} onClick={make}>Build</Button>
            <Button kind={b.unsigned && !b.signed ? 'primary' : undefined} disabled={!b.unsigned} onClick={sign}>Sign as {b.from}</Button>
            <Button disabled={!b.signed} onClick={test}>Ask the node</Button>
            <Button kind={b.signed && !b.sent ? 'primary' : undefined} disabled={!b.signed || !!chain.busy || !!b.sent} onClick={send}>Send</Button>
          </div>
          {b.verdict && (b.verdict.ok ? <Note tone="good">The node would accept it.</Note> : <Note tone="warning"><b>{explain(b.verdict.reason ?? '')}</b> <span className="mono">{b.verdict.reason}</span></Note>)}
          {b.sent && <Note tone="good">Sent. It is waiting for a block. <Button small disabled={!!chain.busy} onClick={() => mineBlocks(1)}>Mine a block</Button></Note>}
          {b.decoded && (
            <div className="stack">
              <KV rows={[
                [b.signed ? 'Transaction id' : 'Id, before signing', <code className="learn-wrap">{b.decoded.txid}</code>],
                ['Size', `${b.decoded.vsize} vbytes, ${b.decoded.weight} weight units`],
                ...b.decoded.vin.map((i, n) => [`Input ${n + 1}: proof of the right to spend`, i.txinwitness?.length ? <div>{i.txinwitness.map((w, k) => <code key={k} className="learn-wrap">{w || '(empty)'}<br /></code>)}</div> : i.scriptSig?.hex ? <code className="learn-wrap">{i.scriptSig.asm}</code> : <span className="muted">missing until it is signed</span>] as [string, React.ReactNode]),
                ...b.decoded.vout.map((o) => [`Output ${o.n + 1}: who may spend it`, <code className="learn-wrap">{o.scriptPubKey.asm}</code>] as [string, React.ReactNode]),
              ]} />
              <details><summary>As it is sent</summary><pre className="output btc-hex">{b.signed ?? b.unsigned}</pre></details>
            </div>
          )}
        </Section>
      </div>
    </>
  )
}
