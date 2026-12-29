// RLP and the bytes of a transaction. The encoder is in lib/rlp.ts.
import { useState } from 'react'
import { bytesToHex, hexToBytes, recoverAddress, stringToBytes, toHex, type Hex } from 'viem'
import { Button, Field, Input, KV, Note, Select, Stat, Stats } from '../components/ui'
import { receiptOf, rpc } from '../lib/chain'
import { int as n } from '../lib/format'
import { encode, encodeTx, header, int, TX_TYPES, type Item, type NodeTx } from '../lib/rlp'
import { useRun } from './learn-common'
import type { LabView } from './learn-labs'
import { GWEI, latestBlock, signer, Verdict, Wrap } from './learn-ethereum-parts'

/** Text is its UTF-8 bytes, `0x…` is bytes, a whole number is an integer, a list is a list. */
function toItem(v: unknown): Item {
  if (Array.isArray(v)) return v.map(toItem)
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v) || v < 0) throw new Error('RLP has whole numbers from zero up only. Write a very large one as 0x… bytes.')
    return int(v)
  }
  if (typeof v !== 'string') throw new Error('Use texts, whole numbers and lists only.')
  if (!v.startsWith('0x')) return stringToBytes(v)
  if (!/^0x([0-9a-f]{2})*$/i.test(v)) throw new Error(`${v} is not a whole number of bytes`)
  return hexToBytes(v as Hex)
}

/** The encoding with its header bytes marked. */
function Encoded({ item }: { item: Item }): React.ReactNode {
  const bytes = encode(item)
  if (!Array.isArray(item)) {
    const head = bytes.length - item.length
    return <>{head > 0 && <b className="learn-eth-head">{bytesToHex(bytes.slice(0, head)).slice(2)}</b>}<span>{bytesToHex(item).slice(2)}</span> </>
  }
  const body = item.reduce((a, i) => a + encode(i).length, 0)
  return <><b className="learn-eth-head">{bytesToHex(header(0xc0, body)).slice(2)}</b> {item.map((i, k) => <Encoded key={k} item={i} />)}</>
}

const RlpView: LabView = ({ values, onResult }) => {
  const [text, setText] = useState(values.input ?? '["cat", "dog"]')
  const [item, setItem] = useState<Item>()
  const { run, box } = useRun()
  const go = () => run(async () => {
    setItem(undefined)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error('Write it as JSON, for example ["cat", ["dog", 1024]]')
    }
    const i = toItem(parsed)
    setItem(i)
    onResult({ length: String(encode(i).length) })
  })
  return (
    <div className="stack">
      <Field label="Value to encode" hint='JSON: "text", "0x0102", 1024, or a list of these'><Input mono value={text} onValue={setText} /></Field>
      <div><Button kind="primary" icon="play" onClick={go}>Encode</Button></div>
      {box}
      {item && (
        <>
          <Stats><Stat label="Bytes" value={encode(item).length} /></Stats>
          <div className="learn-eth-bytes" aria-label="Encoding">0x <Encoded item={item} /></div>
          <div className="muted">Highlighted bytes are headers: they say what follows and how long it is.</div>
        </>
      )}
    </div>
  )
}

const TYPES = [{ value: '2', label: 'EIP-1559 (type 2)' }, { value: '0', label: 'Legacy' }, { value: '1', label: 'Access list (type 1)' }]

interface Shown { tx: NodeTx; node: Hex; enc: ReturnType<typeof encodeTx>; recovered: Hex }

const TxView: LabView = ({ values, onResult }) => {
  const [type, setType] = useState(values.type ?? '2')
  const [amount, setAmount] = useState('1000')
  const [out, setOut] = useState<Shown>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    setOut(undefined)
    if (!/^\d+$/.test(amount.trim())) throw new Error('The value is a whole number of wei')
    const [from, to] = [signer(0), signer(1)]
    // The kind of fee given decides the type the node signs.
    const price = toHex(BigInt((await latestBlock()).baseFeePerGas) * 2n + GWEI)
    const fees = type === '2' ? {} : { gasPrice: price, ...(type === '1' ? { accessList: [{ address: to, storageKeys: [`0x${'0'.repeat(64)}`] }] } : {}) }
    const hash = await rpc<Hex>('eth_sendTransaction', { from, to, value: toHex(BigInt(amount.trim())), ...fees })
    await receiptOf(hash)
    const [tx, node] = await Promise.all([rpc<NodeTx>('eth_getTransactionByHash', hash), rpc<Hex>('eth_getRawTransactionByHash', hash)])
    const enc = encodeTx(tx)
    const recovered = await recoverAddress({ hash: enc.signingHash, signature: { r: tx.r, s: tx.s, yParity: enc.yParity } })
    setOut({ tx, node, enc, recovered })
    onResult({ first: enc.raw.slice(0, 4), type: String(Number(tx.type)) })
  })
  const prefix = out && Number(out.tx.type)
  const list = out && hexToBytes(out.enc.raw).slice(prefix ? 1 : 0)
  const listHead = out && list!.length - out.enc.fields.reduce((a, f) => a + encode(f.item).length, 0)
  return (
    <div className="stack">
      <div className="row end">
        <Field label="Transaction type"><Select value={type} onValue={(v) => { setType(v); setOut(undefined) }} options={TYPES} /></Field>
        <div className="learn-narrow"><Field label="Value (wei)"><Input mono value={amount} onValue={setAmount} /></Field></div>
        <Button kind="primary" icon="play" disabled={busy} onClick={go}>{busy ? 'Sending…' : 'Send and encode'}</Button>
      </div>
      {box}
      {out && (
        <>
          <Note>The node signed this with its own unlocked key. Everything below is built from the fields the node reports.</Note>
          <table className="table learn-eth-fields">
            <thead><tr><th>Field</th><th>Value</th><th>RLP bytes</th></tr></thead>
            <tbody>
              {!!prefix && <tr><td>type byte</td><td>{prefix}</td><td className="mono"><b className="learn-eth-head">0{prefix}</b></td></tr>}
              <tr><td>list header</td><td className="muted">length of all fields</td><td className="mono"><b className="learn-eth-head">{bytesToHex(list!.slice(0, listHead)).slice(2)}</b></td></tr>
              {out.enc.fields.map((f) => (
                <tr key={f.name}><td>{f.name}{f.signature && <div className="muted">signature</div>}</td><td className="mono">{f.value}</td><td className="mono">{bytesToHex(encode(f.item)).slice(2)}</td></tr>
              ))}
            </tbody>
          </table>
          <KV rows={[
            ['Raw transaction', <Wrap>{out.enc.raw}</Wrap>],
            ['Length', `${n((out.enc.raw.length - 2) / 2)} bytes`],
            ['Same bytes as the node', <Verdict ok={out.enc.raw === out.node} yes="Identical" no="Different" />],
            ['Keccak-256 of them', <Wrap>{out.enc.hash}</Wrap>],
            ['Hash from the node', <><Wrap>{out.tx.hash}</Wrap> <Verdict ok={out.enc.hash === out.tx.hash} yes="Same hash" no="Different hash" /></>],
            ['What was signed', <Wrap>{out.enc.signingHash}</Wrap>],
            ['Signer recovered from it', <><Wrap>{out.recovered}</Wrap> <Verdict ok={out.recovered.toLowerCase() === out.tx.from.toLowerCase()} yes="The sender" no="Not the sender" /></>],
          ]} />
        </>
      )}
      <details>
        <summary>The five transaction types</summary>
        <table className="table">
          <thead><tr><th>First byte</th><th>Type</th><th>What it adds</th></tr></thead>
          <tbody>{TX_TYPES.map((t) => <tr key={t.type}><td className="mono">{t.byte}</td><td>{t.name}</td><td>{t.adds}</td></tr>)}</tbody>
        </table>
      </details>
    </div>
  )
}

export const TX_VIEWS = { rlp: RlpView, tx: TxView }
