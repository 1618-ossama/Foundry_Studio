// The fee market of EIP-1559, on real blocks. The formula is in lib/fees.ts.
import { useEffect, useRef, useState } from 'react'
import { toHex, type Hex } from 'viem'
import { Badge, Button, Field, Input, KV, Note, Select, Stat, Stats } from '../components/ui'
import { receiptOf, rpc } from '../lib/chain'
import { nextBaseFee } from '../lib/fees'
import { int } from '../lib/format'
import type { RpcReceipt, RpcTx } from '../types'
import { useRun } from './learn-common'
import type { LabView } from './learn-labs'
import { blockAt, GWEI, gwei, latestBlock, mine, nextFee, poolSize, requireIdleAutomine, setAutomine, signer, Verdict, wei, Wrap, type Block } from './learn-ethereum-parts'

/** What one transaction may spend on running code is at most 16,777,216 gas since Osaka (EIP-7825). */
const CHUNK = 15_000_000n

/**
 * Sends transactions that use exactly `gas` in total: a contract creation whose code is the invalid
 * instruction fails, and a failure of that kind uses all the gas it was given.
 */
async function sendFillers(gas: bigint, maxFee: bigint, tip: bigint) {
  const count = (gas + CHUNK - 1n) / CHUNK
  for (let i = 0n; i < count; i++) {
    const share = gas / count + (i < gas % count ? 1n : 0n)
    await rpc('eth_sendTransaction', { from: signer(Number(i % 2n)), data: '0xfe', gas: toHex(share), maxFeePerGas: toHex(maxFee), maxPriorityFeePerGas: toHex(tip) })
  }
}

const FILLS = [0, 25, 50, 75, 100].map((p) => ({ value: String(p), label: `${p}% of the gas limit` }))
interface Filled { number: bigint; used: bigint; limit: bigint; base: bigint; next: bigint; formula: bigint }

const FillView: LabView = ({ values, onResult }) => {
  const [fill, setFill] = useState(values.fill ?? '100')
  const [rows, setRows] = useState<Filled[]>([])
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    await requireIdleAutomine()
    const parent = await latestBlock()
    const limit = BigInt(parent.gasLimit)
    const maxFee = (await nextFee()) * 2n + GWEI
    try {
      await setAutomine(false)
      await sendFillers((limit * BigInt(fill)) / 100n, maxFee, GWEI)
      await mine()
    } finally {
      await setAutomine(true)
    }
    const block = await blockAt(BigInt(parent.number) + 1n)
    const [base, used] = [BigInt(block.baseFeePerGas), BigInt(block.gasUsed)]
    const row = { number: BigInt(block.number), used, limit: BigInt(block.gasLimit), base, next: await nextFee(), formula: nextBaseFee(base, used, BigInt(block.gasLimit)) }
    setRows((r) => [...r, row].slice(-6))
    onResult({ change: String(Math.round((Number(row.next - base) * 1000) / Number(base)) / 10) })
  })
  const last = rows[rows.length - 1]
  return (
    <div className="stack">
      <div className="row end">
        <Field label="Fill the next block to"><Select value={fill} onValue={setFill} options={FILLS} /></Field>
        <Button kind="primary" icon="play" disabled={busy} onClick={go}>{busy ? 'Mining…' : 'Fill and mine a block'}</Button>
      </div>
      {box}
      {last && (
        <>
          <Stats>
            <Stat label="Gas used" value={int(last.used)} sub={`target ${int(last.limit / 2n)}`} />
            <Stat label="Base fee of this block" value={gwei(last.base)} />
            <Stat label="Base fee of the next" value={gwei(last.next)} />
          </Stats>
          <KV rows={[
            ['Formula', <Wrap>{int(last.base)} {last.used >= last.limit / 2n ? '+' : '−'} {int(last.base)} × {int(last.used >= last.limit / 2n ? last.used - last.limit / 2n : last.limit / 2n - last.used)} / {int(last.limit / 2n)} / 8 = {int(last.formula)} wei</Wrap>],
            ['The node gives its next block', <>{wei(last.next)} <Verdict ok={last.next === last.formula} yes="Same as the formula" no="Differs from the formula" /></>],
          ]} />
          <table className="table">
            <thead><tr><th>Block</th><th>Full</th><th>Base fee (wei)</th><th>Next (wei)</th></tr></thead>
            <tbody>{rows.map((r) => <tr key={String(r.number)}><td>{String(r.number)}</td><td>{Number((r.used * 100n) / r.limit)}%</td><td className="mono">{int(r.base)}</td><td className="mono">{int(r.next)}</td></tr>)}</tbody>
          </table>
        </>
      )}
    </div>
  )
}

const parseGwei = (s: string, what: string) => {
  if (!/^\d{1,6}(\.\d{1,9})?$/.test(s.trim())) throw new Error(`${what} is a number of gwei, such as 2 or 0.5`)
  return BigInt(Math.round(Number(s) * 1e9))
}

interface Split { base: bigint; price: bigint; gas: bigint; paid: bigint; producer: bigint; miner: Hex }

const SplitView: LabView = ({ values, onResult }) => {
  const [maxFee, setMaxFee] = useState(values.maxFee ?? '50')
  const [tip, setTip] = useState(values.tip ?? '2')
  const [out, setOut] = useState<Split>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    setOut(undefined)
    await requireIdleAutomine()
    const [from, to, value] = [signer(0), signer(1), 1n]
    const hash = await rpc<Hex>('eth_sendTransaction', { from, to, value: toHex(value), maxFeePerGas: toHex(parseGwei(maxFee, 'The max fee')), maxPriorityFeePerGas: toHex(parseGwei(tip, 'The priority fee')) })
    const receipt = await receiptOf(hash)
    const n = BigInt(receipt.blockNumber)
    const block: Block = await blockAt(n)
    if (block.transactions.length !== 1) throw new Error('Other transactions went into the same block. Run it again.')
    const balance = async (who: Hex, at: bigint) => BigInt(await rpc<Hex>('eth_getBalance', who, toHex(at)))
    const [before, after, f0, f1] = await Promise.all([balance(block.miner, n - 1n), balance(block.miner, n), balance(from, n - 1n), balance(from, n)])
    const s = { base: BigInt(block.baseFeePerGas), price: BigInt(receipt.effectiveGasPrice), gas: BigInt(receipt.gasUsed), paid: f0 - f1 - value, producer: after - before, miner: block.miner }
    setOut(s)
    onResult({ producer: String(s.producer), burned: String(s.paid - s.producer) })
  })
  return (
    <div className="stack">
      <div className="row end">
        <div className="learn-narrow"><Field label="Max fee per gas (gwei)"><Input mono value={maxFee} onValue={setMaxFee} /></Field></div>
        <div className="learn-narrow"><Field label="Priority fee (gwei)"><Input mono value={tip} onValue={setTip} /></Field></div>
        <Button kind="primary" icon="play" disabled={busy} onClick={go}>Send a transfer</Button>
      </div>
      {box}
      {out && (
        <>
          <Stats>
            <Stat label="Sender paid" value={wei(out.paid)} sub="without the 1 wei sent" />
            <Stat label="Producer received" value={wei(out.producer)} />
            <Stat label="Burned" value={wei(out.paid - out.producer)} />
          </Stats>
          <KV rows={[
            ['Gas used', int(out.gas)],
            ['Base fee of the block', gwei(out.base)],
            ['Price per gas paid', <>{gwei(out.price)} <span className="muted">= base fee + {gwei(out.price - out.base)}</span></>],
            ['Base fee × gas', wei(out.base * out.gas)],
            ['Burned equals it', <Verdict ok={out.paid - out.producer === out.base * out.gas} yes="Yes" no="No" />],
            ['Producer of this block', <Wrap>{out.miner}</Wrap>],
          ]} />
          <Note>Anvil names the zero address as the producer of its blocks. The balances are read from the node before and after the block.</Note>
        </>
      )}
    </div>
  )
}

interface Waiting { hash: Hex; maxFee: bigint; next: bigint; pool: number; used: bigint; limit: bigint }

const WaitView: LabView = ({ onResult }) => {
  const [waiting, setWaiting] = useState<Waiting>()
  const [dropped, setDropped] = useState<{ pool: number; known: boolean; block: bigint; next: bigint }>()
  const [sent, setSent] = useState<{ receipt: RpcReceipt; maxFee: bigint }>()
  const { busy, run, box } = useRun()
  /** True while we are the reason automine is off. */
  const held = useRef(false)
  const gone = useRef(false)
  const release = async () => {
    held.current = false
    await setAutomine(true)
  }
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      if (held.current) void release().catch(() => {})
    }
    // Only on leaving.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const send = () => run(async () => {
    setWaiting(undefined)
    setDropped(undefined)
    setSent(undefined)
    await requireIdleAutomine()
    const parent = await latestBlock()
    const maxFee = await nextFee()
    const limit = BigInt(parent.gasLimit)
    try {
      held.current = true
      await setAutomine(false)
      // It offers the current base fee and next to no tip, so the others are taken first.
      const hash = await rpc<Hex>('eth_sendTransaction', { from: signer(2), to: signer(3), value: '0x1', gas: toHex(21_000), maxFeePerGas: toHex(maxFee), maxPriorityFeePerGas: '0x1' })
      await sendFillers(limit, maxFee * 2n + GWEI * 2n, GWEI)
      await mine()
      const tx = await rpc<RpcTx | null>('eth_getTransactionByHash', hash)
      if (!tx || tx.blockNumber) throw new Error('The small transfer went into the full block. This experiment needs a node that takes the highest fees first.')
      const w = { hash, maxFee, next: await nextFee(), pool: await poolSize(), used: BigInt((await latestBlock()).gasUsed), limit }
      setWaiting(w)
      onResult({ waiting: String(w.pool) })
    } catch (e) {
      await release()
      throw e
    }
    if (gone.current) await release()
  })

  const mineNext = () => run(async () => {
    try {
      await mine()
      const tx = await rpc<RpcTx | null>('eth_getTransactionByHash', waiting!.hash)
      setDropped({ pool: await poolSize(), known: !!tx, block: BigInt((await latestBlock()).number), next: await nextFee() })
    } finally {
      await release()
    }
  })

  const again = () => run(async () => {
    const maxFee = (await nextFee()) * 2n
    const hash = await rpc<Hex>('eth_sendTransaction', { from: signer(2), to: signer(3), value: '0x1', maxFeePerGas: toHex(maxFee), maxPriorityFeePerGas: '0x1' })
    setSent({ receipt: await receiptOf(hash), maxFee })
  })

  const pending = !!waiting && !dropped
  return (
    <div className="stack">
      <div className="row">
        <Button kind={pending ? undefined : 'primary'} icon="play" disabled={busy || pending} onClick={send}>Send into a full block</Button>
        <Button kind={pending ? 'primary' : undefined} icon="layers" disabled={busy || !pending} onClick={mineNext}>Mine the next block</Button>
        <Button kind={dropped && !sent ? 'primary' : undefined} disabled={busy || !dropped} onClick={again}>Send it again</Button>
      </div>
      {pending && <Note tone="warning">No block is mined until you press the button. Leaving this step turns automine back on.</Note>}
      {box}
      {waiting && (
        <>
          <Stats><Stat label="Full block" value={`${Number((waiting.used * 100n) / waiting.limit)}%`} /><Stat label="Waiting in the pool" value={waiting.pool} /></Stats>
          <KV rows={[
            ['Waiting transaction', <Wrap>{waiting.hash}</Wrap>],
            ['Its max fee per gas', wei(waiting.maxFee)],
            ['Base fee of the next block', wei(waiting.next)],
            ['Can it go in?', waiting.maxFee < waiting.next ? <Badge tone="warning">No: the base fee is above its max fee</Badge> : <Badge tone="good">Yes</Badge>],
          ]} />
        </>
      )}
      {dropped && (
        <>
          <KV rows={[
            ['After block', int(dropped.block)],
            ['Waiting in the pool', String(dropped.pool)],
            ['The node still knows the transaction', dropped.known ? 'Yes' : 'No'],
          ]} />
          {!dropped.known && <Note>This Anvil version removed the transaction when it built a block, without an error. A node of a public network usually keeps such a transaction for a while, until the base fee falls far enough. In both cases nothing was paid.</Note>}
        </>
      )}
      {sent && <KV rows={[['Sent again with max fee', wei(sent.maxFee)], ['Included in block', int(sent.receipt.blockNumber)]]} />}
    </div>
  )
}

export const FEE_VIEWS = { fill: FillView, split: SplitView, wait: WaitView }
