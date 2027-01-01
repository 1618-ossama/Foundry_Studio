// Blob transactions (EIP-4844) and the price of blob gas. The formulas are in lib/fees.ts.
import { useState } from 'react'
import { bytesToHex, hexToBytes, type Hex } from 'viem'
import { call } from '../backend'
import { LineChart } from '../components/charts'
import { Button, Field, Input, KV, Note, Select, Stat, Stats } from '../components/ui'
import { rpc } from '../lib/chain'
import { blobBaseFee, fakeExponential, GAS_PER_BLOB, nextExcessBlobGas, type BlobParams } from '../lib/fees'
import { int } from '../lib/format'
import { toInt, type NodeTx } from '../lib/rlp'
import { get } from '../store'
import type { RpcReceipt } from '../types'
import { tool, useRun } from './learn-common'
import type { LabView } from './learn-labs'
import { blockAt, latestBlock, mine, nodeInfo, requireIdleAutomine, setAutomine, signer, Verdict, Wrap, type NodeInfo } from './learn-ethereum-parts'

const KEY = 'learn-blob'

/** `cast send --blob` reads a file; the app's own data store writes one. Returns cast's output. */
async function sendBlob(value: unknown, from: Hex, to: Hex, wait: boolean) {
  const url = get().node.url
  if (!url) throw new Error('Start Anvil first.')
  const { data_dir } = await call<{ data_dir: string }>('toolchain.status')
  await call('store.set', { key: KEY, value })
  try {
    const out = await tool('cast', ['send', '--rpc-url', url, '--unlocked', '--from', from, '--blob', '--path', `${data_dir}/${KEY}.json`, to, ...(wait ? ['--json'] : ['--async'])])
    if (out.code) throw new Error(out.stderr.trim() || 'cast could not send the blob transaction')
    return out.stdout.trim()
  } finally {
    await call('store.set', { key: KEY, value: null })
  }
}

/**
 * How cast lays data into a blob: 4,096 field elements of 32 bytes. The first byte of each stays
 * zero, so that the number stays below the modulus of the curve. The first element holds the length.
 */
function readBlobs(blobs: Hex[]) {
  const all = blobs.map((b) => hexToBytes(b))
  const length = Number(toInt(all[0].slice(1, 9)))
  const out = new Uint8Array(length)
  let at = 0
  for (const [n, blob] of all.entries()) {
    for (let i = n ? 0 : 1; i < 4096 && at < length; i++) {
      const chunk = blob.slice(i * 32 + 1, i * 32 + 32).slice(0, length - at)
      out.set(chunk, at)
      at += chunk.length
    }
  }
  return out
}

const BATCH = `[
  { "from": "alice", "to": "bob", "amount": 5 },
  { "from": "bob", "to": "carol", "amount": 2 },
  { "from": "carol", "to": "alice", "amount": 1 }
]`

interface Sent { receipt: RpcReceipt & { blobGasUsed?: Hex; blobGasPrice?: Hex }; tx: NodeTx; raw: Hex; blob: Hex; data: Uint8Array; calldataGas: bigint }

const BlobView: LabView = ({ values, onResult }) => {
  const [text, setText] = useState(values.batch ?? BATCH)
  const [out, setOut] = useState<Sent>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    setOut(undefined)
    let batch: unknown
    try {
      batch = JSON.parse(text)
    } catch {
      throw new Error('The batch must be valid JSON')
    }
    if (text.length > 100_000) throw new Error('Keep the batch below 100,000 characters')
    const [from, to] = [signer(0), signer(1)]
    const receipt = JSON.parse(await sendBlob(batch, from, to, true)) as Sent['receipt']
    const hash = receipt.transactionHash
    const [tx, raw, blobs] = await Promise.all([rpc<NodeTx>('eth_getTransactionByHash', hash), rpc<Hex>('eth_getRawTransactionByHash', hash), rpc<Hex[]>('anvil_getBlobsByTransactionHash', hash)])
    const data = readBlobs(blobs)
    const calldataGas = BigInt(await rpc<Hex>('eth_estimateGas', { from, to, data: bytesToHex(data) }))
    setOut({ receipt, tx, raw, blob: blobs[0], data, calldataGas })
    onResult({ blobgas: String(BigInt(receipt.blobGasUsed ?? 0)), blobs: String(blobs.length) })
  })
  const elements = out && Math.ceil(out.data.length / 31) + 1
  return (
    <div className="stack">
      <Field label="Batch of a rollup (made up for this lesson)"><textarea className="input mono" spellCheck={false} rows={5} value={text} onChange={(e) => setText(e.target.value)} /></Field>
      <div><Button kind="primary" icon="play" disabled={busy} onClick={go}>{busy ? 'Sending…' : 'Send as a blob'}</Button></div>
      {box}
      {out && (
        <>
          <Stats>
            <Stat label="Data" value={`${int(out.data.length)} bytes`} />
            <Stat label="Blob gas used" value={int(BigInt(out.receipt.blobGasUsed ?? 0))} />
            <Stat label="Execution gas used" value={int(out.receipt.gasUsed)} />
            <Stat label="The same bytes as calldata" value={`${int(out.calldataGas)} gas`} />
          </Stats>
          <KV rows={[
            ['First byte of the raw transaction', <Wrap>{out.raw.slice(0, 4)}</Wrap>],
            ['Size of the raw transaction', `${int((out.raw.length - 2) / 2)} bytes: the blob is not part of it`],
            ['Blob versioned hash', <Wrap>{out.tx.blobVersionedHashes?.join(' ')}</Wrap>],
            ['Blob gas price', `${BigInt(out.receipt.blobGasPrice ?? 0)} wei`],
          ]} />
          <strong>The blob, first field elements</strong>
          <div className="learn-eth-bytes" aria-label="First field elements">
            {Array.from({ length: Math.min(elements!, 5) }, (_, i) => {
              const e = out.blob.slice(2 + i * 64, 66 + i * 64)
              return <div key={i}><span className="muted">{i} </span><b className="learn-eth-head">{e.slice(0, 2)}</b>{e.slice(2)}</div>
            })}
          </div>
          <div className="muted">A blob is always 131,072 bytes. Element 0 holds the length of the data; the rest after your data is zeros.</div>
          <strong>Read back from the node</strong>
          <div className="muted">The batch was written to a file for <code>cast send --blob</code>, so its spacing and the order of its keys may differ from what you typed.</div>
          <pre className="output learn-output">{new TextDecoder().decode(out.data)}</pre>
        </>
      )}
    </div>
  )
}

const params = ({ blobParams: b }: NodeInfo): BlobParams => ({ target: BigInt(b.targetBlobCount), max: BigInt(b.maxBlobCount), fraction: BigInt(b.updateFraction), minFee: BigInt(b.minBlobFee), baseCost: BigInt(b.blobBaseCost) })

const Limits = ({ info }: { info: NodeInfo }) => (
  <KV rows={[
    ['Hardfork of this node', info.hardFork],
    ['Target and maximum blobs per block', `${info.blobParams.targetBlobCount} and ${info.blobParams.maxBlobCount}`],
    ['Maximum blobs per transaction', String(info.blobParams.maxBlobsPerTx)],
    ['Update fraction', int(info.blobParams.updateFraction)],
    ['Lowest price, and reserve price factor', `${BigInt(info.blobParams.minBlobFee)} wei, ${info.blobParams.blobBaseCost}`],
  ]} />
)

interface Market { info: NodeInfo; used: bigint; excess: bigint; baseFee: bigint; next: bigint; predicted: bigint; price: bigint }

const EACH = [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: `${n} + ${n} + ${n} = ${3 * n} blobs` }))

const MarketView: LabView = ({ values, onResult }) => {
  const [each, setEach] = useState(values.each ?? '5')
  const [out, setOut] = useState<Market>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    setOut(undefined)
    await requireIdleAutomine()
    const info = await nodeInfo()
    const before = BigInt((await latestBlock()).number)
    // Just over (n - 1) blobs of text, so that each transaction needs n.
    const filler = 'x'.repeat((Number(each) - 1) * 4096 * 31 + 1000)
    try {
      await setAutomine(false)
      for (const i of [0, 1, 2]) await sendBlob(filler, signer(i), signer(3), false)
      await mine()
    } finally {
      await setAutomine(true)
    }
    const full = await blockAt(before + 1n)
    await mine()
    const after = await blockAt(before + 2n)
    const p = params(info)
    const parent = { excess: BigInt(full.excessBlobGas ?? 0), used: BigInt(full.blobGasUsed ?? 0), baseFee: BigInt(full.baseFeePerGas) }
    const next = BigInt(after.excessBlobGas ?? 0)
    setOut({ info, used: parent.used, excess: parent.excess, baseFee: parent.baseFee, next, predicted: nextExcessBlobGas(parent, p), price: blobBaseFee(next, p) })
    onResult({ excess: String(next), used: String(parent.used) })
  })
  return (
    <div className="stack">
      <div className="row end">
        <Field label="Three blob transactions in one block"><Select value={each} onValue={setEach} options={EACH} /></Field>
        <Button kind="primary" icon="play" disabled={busy} onClick={go}>{busy ? 'Sending…' : 'Send them and mine'}</Button>
      </div>
      {box}
      {out && (
        <>
          <Stats><Stat label="Blobs in the block" value={String(out.used / GAS_PER_BLOB)} /><Stat label="Excess before" value={int(out.excess)} /><Stat label="Excess after" value={int(out.next)} /><Stat label="Blob price after" value={`${out.price} wei`} /></Stats>
          <KV rows={[
            ['Blob gas used in the block', int(out.used)],
            ['The node records as excess of the next block', int(out.next)],
            ['Calculated here', <>{int(out.predicted)} <Verdict ok={out.predicted === out.next} yes="Same" no="Differs" /></>],
          ]} />
          <Limits info={out.info} />
        </>
      )}
    </div>
  )
}

const PriceView: LabView = ({ values, onResult }) => {
  const [excess, setExcess] = useState(values.excess ?? '10000000')
  const [out, setOut] = useState<{ info: NodeInfo; excess: bigint; price: bigint; nodeExcess: bigint; node: bigint; ours: bigint }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    setOut(undefined)
    if (!/^\d{1,9}$/.test(excess.trim())) throw new Error('The excess is a whole number of blob gas, below one thousand million')
    const x = BigInt(excess.trim())
    const info = await nodeInfo()
    const p = params(info)
    const head = await latestBlock()
    const nodeExcess = BigInt(head.excessBlobGas ?? 0)
    const node = BigInt(await rpc<Hex>('eth_blobBaseFee'))
    setOut({ info, excess: x, price: blobBaseFee(x, p), nodeExcess, node, ours: blobBaseFee(nodeExcess, p) })
    onResult({ price: String(blobBaseFee(x, p)) })
  })
  const points = out && Array.from({ length: 41 }, (_, i) => {
    const x = (out.excess * 2n * BigInt(i)) / 40n
    return [Number(x), Number(blobBaseFee(x, params(out.info)))] as [number, number]
  })
  return (
    <div className="stack">
      <div className="row end">
        <Field label="Excess blob gas"><Input mono value={excess} onValue={setExcess} /></Field>
        <Button kind="primary" icon="play" disabled={busy} onClick={go}>Calculate the price</Button>
      </div>
      {box}
      {out && (
        <>
          <Stats><Stat label="Blob base fee" value={`${int(out.price)} wei`} /><Stat label="One blob costs" value={`${int(out.price * GAS_PER_BLOB)} wei`} /></Stats>
          <Note>This is a calculation with the parameters of this node. No block here has that excess.</Note>
          <LineChart series={[{ name: 'Blob base fee (wei)', slot: 0, points: points!, area: true }]} xLabel="excess blob gas" />
          <KV rows={[
            ['fake_exponential(1, excess, fraction)', <Wrap>fake_exponential(1, {int(out.excess)}, {int(out.info.blobParams.updateFraction)}) = {int(fakeExponential(1n, out.excess, BigInt(out.info.blobParams.updateFraction)))}</Wrap>],
            ['Price now, from the node', <>{int(out.node)} wei at an excess of {int(out.nodeExcess)} <Verdict ok={out.node === out.ours} yes="Same as calculated" no="Differs from the calculation" /></>],
          ]} />
          <Limits info={out.info} />
        </>
      )}
    </div>
  )
}

export const BLOB_VIEWS = { blob: BlobView, blobfee: MarketView, blobprice: PriceView }
