// The app's own question before anything a view asked for is sent.
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { toHex } from 'viem'
import type { Consent } from '../backend'
import { useFee } from '../components/ConfirmAttached'
import { useLabels } from '../components/labels'
import { AccountSelect, Button, CalledName, Hash, KV, Modal, Note } from '../components/ui'
import { chainName } from '../lib/chain-names'
import { eth } from '../lib/format'
import { useStore } from '../store'
import type { SendRequest } from './bridge'
import { decodeCallAt } from './registry'

export function ConfirmSend({ plugin, tx, onReject, onSend }: { plugin: string; tx: SendRequest; onReject: () => void; onSend: (from: `0x${string}`, consent?: Consent) => void }) {
  const accounts = useStore((s) => s.accounts)
  const labels = useLabels()
  const url = useStore((s) => s.node.url)
  const attached = useStore((s) => s.node.attached)
  const [from, setFrom] = useState<string>(accounts[0] ?? '')
  // A click already on its way when the dialog appears must not send anything.
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setArmed(true), 800)
    return () => clearTimeout(t)
  }, [])
  const call = tx.to && tx.data ? decodeCallAt(tx.to, tx.data, labels) : undefined
  const fee = useFee(attached ? { from: from as `0x${string}`, to: tx.to, data: tx.data, value: toHex(tx.value) } : undefined)
  return createPortal(
    <Modal title="A plugin asks to send a transaction" onClose={onReject} footer={
      <>
        <Button autoFocus onClick={onReject}>Reject</Button>
        <Button kind="primary" disabled={!armed || !from} onClick={() => onSend(from as `0x${string}`, attached ? { confirmed: attached.id } : undefined)}>Send transaction</Button>
      </>
    }>
      <p>Requested by the plugin <code className="mono">{plugin}</code>. Nothing is sent unless you press Send transaction.</p>
      {attached && !attached.test && <Note tone="warning">This node is not a test node. What you send may move real money and cannot be undone.</Note>}
      <AccountSelect value={from} onValue={setFrom} />
      <KV rows={[
        ...(attached
          ? [['Chain', `${chainName(attached.chainId)} (chain id ${attached.chainId ?? 'unknown'})`], ['Host', <span key="h" className="mono">{attached.host}</span>], ['Largest fee', fee]] as [ReactNode, ReactNode][]
          : [['Node', <span key="n" className="mono">{url}</span>]] as [ReactNode, ReactNode][]),
        ['To', tx.to ? <Hash key="t" value={tx.to} full /> : 'New contract'],
        ['Value', eth(tx.value)],
        ['Call', tx.data && tx.data !== '0x' ? <span key="c" className="mono">{call ? <><CalledName to={tx.to!} call={call} labels={labels} />({call.args.map((a) => `${a.name}: ${a.value}`).join(', ')})</> : `Unknown ${tx.data.slice(0, 10)}`}</span> : 'None, a plain transfer'],
      ]} />
      {tx.data && tx.data !== '0x' && <div className="output plg-data">{tx.data}</div>}
    </Modal>,
    document.body,
  )
}
