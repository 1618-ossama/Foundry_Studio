// Logs and the filter over them in every block header. The bit arithmetic is in lib/bloom.ts.
import { useState } from 'react'
import { hexToBytes, pad, toHex, type Hex } from 'viem'
import { Button, Field, Input, KV, Note, Stat, Stats } from '../components/ui'
import { bitsSet, bloomBits, bloomOf, hasBit, mightContain } from '../lib/bloom'
import { receiptOf, rpc } from '../lib/chain'
import { assemble } from '../lib/evm'
import { int } from '../lib/format'
import { useRun } from './learn-common'
import type { LabView } from './learn-labs'
import { blockAt, signer, Verdict, Wrap } from './learn-ethereum-parts'

interface RpcLog { address: Hex; topics: Hex[] }

/** Calldata: how many logs, and the first topic. Each further log has the next number as its topic. */
const RUNTIME = assemble(`
  PUSH 0
  loop:
    DUP1 PUSH 0 CALLDATALOAD GT ISZERO @end JUMPI
    DUP1 PUSH 32 CALLDATALOAD ADD PUSH 0 PUSH 0 LOG1
    PUSH 1 ADD
    @loop JUMP
  end:
    STOP`).slice(2)
/** Copies the runtime code behind these 11 bytes into memory and returns it. */
const INIT = `0x60${(RUNTIME.length / 2).toString(16).padStart(2, '0')}80600b6000396000f3${RUNTIME}` as Hex

async function emit(count: number, first: bigint, known?: Hex) {
  let emitter = known
  if (!emitter || (await rpc<Hex>('eth_getCode', emitter, 'latest')) === '0x') {
    emitter = (await receiptOf(await rpc<Hex>('eth_sendTransaction', { from: signer(), data: INIT }))).contractAddress!
  }
  const data = `${pad(toHex(count))}${pad(toHex(first)).slice(2)}` as Hex
  const hash = await rpc<Hex>('eth_sendTransaction', { from: signer(), to: emitter, data, gas: toHex(2_000_000) })
  const receipt = await receiptOf(hash)
  if (receipt.status !== '0x1') throw new Error('The transaction that emits the logs failed')
  const block = await blockAt(BigInt(receipt.blockNumber))
  return { emitter, receipt, block, logs: receipt.logs as unknown as RpcLog[], header: hexToBytes(block.logsBloom) }
}
type Emitted = Awaited<ReturnType<typeof emit>>

/** 2,048 squares, bit 0 first. */
function Grid({ bloom, marked = [] }: { bloom: Uint8Array; marked?: number[] }) {
  return (
    <svg className="learn-eth-grid" viewBox="0 0 64 32" role="img" aria-label={`${bitsSet(bloom)} of 2048 bits are set`}>
      {Array.from({ length: 2048 }, (_, i) => <rect key={i} x={i % 64} y={i >> 6} width=".85" height=".85" className={marked.includes(i) ? 'marked' : hasBit(bloom, i) ? 'on' : ''} />)}
    </svg>
  )
}

const BloomView: LabView = ({ values, onResult }) => {
  const [topic, setTopic] = useState(values.topic ?? '7')
  const [out, setOut] = useState<Emitted & { bits: { what: string; value: Hex; bits: number[] }[] }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    if (!/^\d{1,18}$/.test(topic.trim())) throw new Error('The topic is a whole number')
    const e = await emit(1, BigInt(topic.trim()), out?.emitter)
    const log = e.logs[0]
    const bits = [{ what: 'Address of the contract', value: log.address, bits: bloomBits(log.address) }, { what: 'Topic', value: log.topics[0], bits: bloomBits(log.topics[0]) }]
    setOut({ ...e, bits })
    onResult({ bits: String(bitsSet(e.header)) })
  })
  return (
    <div className="stack">
      <div className="row end">
        <div className="learn-narrow"><Field label="Topic of the log"><Input mono value={topic} onValue={setTopic} /></Field></div>
        <Button kind="primary" icon="play" disabled={busy} onClick={go}>Emit one log</Button>
      </div>
      {box}
      {out && (
        <>
          <table className="table learn-eth-fields">
            <thead><tr><th>Entry</th><th>Value</th><th>Its 3 bits</th></tr></thead>
            <tbody>{out.bits.map((b) => <tr key={b.what}><td>{b.what}</td><td className="mono">{b.value}</td><td className="mono">{b.bits.join(', ')}</td></tr>)}</tbody>
          </table>
          <Stats><Stat label="Bits set in the header" value={`${bitsSet(out.header)} of 2048`} /></Stats>
          <Grid bloom={out.header} marked={out.bits.flatMap((b) => b.bits)} />
          <KV rows={[['Calculated from the log, compared with the header', <Verdict ok={bloomOf(out.logs).every((x, i) => x === out.header[i])} yes="Identical" no="Different" />], ['Block', int(out.receipt.blockNumber)]]} />
        </>
      )}
    </div>
  )
}

const MANY = 200

const SearchView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<Emitted & { found: Hex; tries: number; matches: number; bits: number[] }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    setOut(undefined)
    const e = await emit(MANY, 1n)
    const used = new Set(e.logs.map((l) => l.topics[0]))
    // Topics that no log has, one after another, until the filter says "perhaps".
    let tries = 0
    let found: Hex | undefined
    while (!found) {
      if (++tries > 1_000_000) throw new Error('No false positive in a million tries. Run it again.')
      const candidate = pad(toHex(MANY + tries))
      if (!used.has(candidate) && mightContain(e.header, candidate)) found = candidate
    }
    const matches = (await rpc<unknown[]>('eth_getLogs', { fromBlock: e.block.number, toBlock: e.block.number, topics: [found] })).length
    setOut({ ...e, found, tries, matches, bits: bloomBits(found) })
    onResult({ matches: matches ? 'yes' : 'no' })
  })
  return (
    <div className="stack">
      <div><Button kind="primary" icon="play" disabled={busy} onClick={go}>{busy ? 'Working…' : `Emit ${MANY} logs and search`}</Button></div>
      {box}
      {out && (
        <>
          <Stats><Stat label="Logs in the block" value={out.logs.length} /><Stat label="Bits set" value={`${bitsSet(out.header)} of 2048`} /><Stat label="Topics tried" value={int(out.tries)} /></Stats>
          <KV rows={[
            ['A topic no log has', <Wrap>{out.found}</Wrap>],
            ['Its 3 bits', out.bits.join(', ')],
            ['The header filter says', mightContain(out.header, out.found) ? 'Perhaps present' : 'Certainly absent'],
            ['eth_getLogs for it in this block', `${out.matches} logs`],
          ]} />
          <Grid bloom={out.header} marked={out.bits} />
          <Note>A light reader of the chain has to fetch the receipts of this block to learn that the topic is not there.</Note>
        </>
      )}
    </div>
  )
}

export const BLOOM_VIEWS = { bloom: BloomView, bloomsearch: SearchView }
