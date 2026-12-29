import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatEther, parseTransaction, recoverTransactionAddress, type Hex, type TransactionSerialized } from 'viem'
import { rpc } from '../lib/chain'
import { chainName } from '../lib/chain-names'
import { decodeCallAt } from '../plugins/registry'
import { answerSend, useStore, type SendQuestion } from '../store'
import { useLabels } from './labels'
import { Button, CalledName, Check, Hash, KV, Modal, Note } from './ui'

interface Tx { from?: Hex; to?: Hex | null; value?: string | null; data?: Hex | null; gas?: string | null; gasPrice?: string | null; maxFeePerGas?: string | null }

/** A signed transaction says for itself what it does. */
function useSigned(raw?: Hex): Tx | undefined {
  const [tx, setTx] = useState<Tx>()
  useEffect(() => {
    if (!raw) return
    let live = true
    void (async () => {
      const t = parseTransaction(raw as TransactionSerialized)
      const from = await recoverTransactionAddress({ serializedTransaction: raw as TransactionSerialized }).catch(() => undefined)
      const hex = (v?: bigint) => (v === undefined ? undefined : `0x${v.toString(16)}`)
      if (live) setTx({ from, to: t.to, value: hex(t.value ?? 0n), data: t.data, gas: hex(t.gas), gasPrice: hex(t.gasPrice), maxFeePerGas: hex(t.maxFeePerGas) })
    })().catch(() => {})
    return () => void (live = false)
  }, [raw])
  return tx
}

/** The most the transaction can cost in fees, as far as the node can tell. */
export function useFee(tx?: Tx) {
  const [fee, setFee] = useState('Asking the node…')
  const key = JSON.stringify(tx)
  useEffect(() => {
    if (!tx) return
    let live = true
    void (async () => {
      const gas = BigInt(tx.gas ?? (await rpc<Hex>('eth_estimateGas', { from: tx.from, to: tx.to ?? undefined, data: tx.data ?? undefined, value: tx.value ?? undefined })))
      let price = tx.maxFeePerGas ?? tx.gasPrice
      if (!price) {
        const [now, block] = await Promise.all([rpc<Hex>('eth_gasPrice'), rpc('eth_getBlockByNumber', 'latest', false)])
        // Room for the base fee to double before the transaction is in.
        price = `0x${(BigInt(now) + BigInt(block.baseFeePerGas ?? 0)).toString(16)}`
      }
      const most = Number(formatEther(gas * BigInt(price))).toLocaleString('en-US', { maximumSignificantDigits: 3 })
      if (live) setFee(`About ${most} ETH at most`)
    })().catch(() => live && setFee('The node could not estimate it'))
    return () => void (live = false)
  }, [key])
  return fee
}

const amount = (v?: string | null) => {
  if (!v) return '0 ETH'
  try {
    return `${formatEther(BigInt(v))} ETH`
  } catch {
    return v // as typed, such as 1ether
  }
}

function Question({ q }: { q: SendQuestion }) {
  const labels = useLabels()
  const [remember, setRemember] = useState(false)
  const signed = useSigned(q.raw)
  // A command's arguments are shown as they are: they are Cast's to read, not ours.
  const tx: Tx | undefined = q.command ? undefined : q.raw ? signed : (q as Tx)
  const sends = !/sign|mktx/i.test(q.method) || /eth_send|send_?transaction/i.test(q.method)
  const moves = !!tx && (!!tx.to || !!tx.data)
  const fee = useFee(moves ? tx : undefined)
  const shown = q.command ? q : tx
  const call = tx?.to && tx.data && tx.data !== '0x' ? decodeCallAt(tx.to, tx.data, labels) : undefined
  const address = (a: string) => <Hash value={a} full />
  const rows: [string, React.ReactNode][] = [
    ['Chain', `${chainName(q.chainId)}${q.chainId == null ? '' : ` (chain id ${q.chainId})`}`],
    ['Host', <span className="mono">{q.host}</span>],
    ['Node', q.client || 'It does not say what it is'],
    ['Request', <span className="mono">{q.method}</span>],
  ]
  if (shown?.from) rows.push(['From', address(shown.from)])
  if (shown?.to) rows.push(['To', address(shown.to)])
  else if (moves && sends) rows.push(['To', 'A new contract'])
  if (moves || q.value) rows.push(['Value', amount(shown?.value)])
  if (moves) {
    const data = tx?.data && tx.data !== '0x' ? tx.data : ''
    rows.push(['Data', !data ? 'None, a plain transfer'
      : call ? <span className="mono"><CalledName to={tx!.to!} call={call} labels={labels} />({call.args.map((a) => `${a.name}: ${a.value}`).join(', ')})</span>
      : `${(data.length - 2) / 2} bytes${tx?.to ? `, unknown function ${data.slice(0, 10)}` : ' of code'}`])
    rows.push(['Largest fee', fee])
  }
  const verb = sends ? 'send' : 'sign'
  return createPortal(
    <Modal title={sends ? 'Send to this chain?' : 'Sign for this chain?'} onClose={() => answerSend(false)} footer={
      <>
        <Button autoFocus onClick={() => answerSend(false)}>Do not {verb}</Button>
        <Button kind="primary" onClick={() => answerSend(true, remember)}>{sends ? 'Send' : 'Sign'}</Button>
      </>
    }>
      <Note tone="warning">{q.test ? 'This is a test node, but the app did not start it.' : 'This node is not a test node. What you send may move real money and cannot be undone.'}</Note>
      <KV rows={rows} />
      {q.command ? <div className="output">{q.command}</div> : !moves && q.params && <div className="output">{q.params}</div>}
      {q.rememberable && <Check checked={remember} onValue={setRemember}>Do not ask again while attached to this node</Check>}
    </Modal>,
    document.body,
  )
}

/** The question before anything is sent to, or signed by, a node the app did not start. */
export function ConfirmAttached() {
  const q = useStore((s) => s.sendQuestion)
  return q && <Question key={q.seq} q={q} />
}
