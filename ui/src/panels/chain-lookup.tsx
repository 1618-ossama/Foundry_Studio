import { useEffect, useState } from 'react'
import { isAddress, type Hex } from 'viem'
import { Badge, Button, Empty, ErrorBox, Hash, Input, KV } from '../components/ui'
import { getBlock, getTx, identify, rpc } from '../lib/chain'
import { errText, eth, int } from '../lib/format'
import { openTx, useChainState, useStore } from '../store'
import type { RpcBlock, RpcTx } from '../types'
import { BlockDetail, functionName } from './chain-detail'

interface Account { address: Hex; balance: bigint; nonce: number; codeSize: number; contract?: string }

async function loadAccount(address: Hex): Promise<Account> {
  const [balance, nonce, code] = await Promise.all([
    rpc<Hex>('eth_getBalance', address, 'latest'),
    rpc<Hex>('eth_getTransactionCount', address, 'latest'),
    rpc<Hex>('eth_getCode', address, 'latest'),
  ])
  const contract = code === '0x' ? undefined : (await identify(address))?.name
  return { address, balance: BigInt(balance), nonce: Number(nonce), codeSize: (code.length - 2) / 2, contract }
}

const Kind = ({ a }: { a: Account }) => (a.codeSize ? <Badge tone="info">Contract{a.contract ? ` · ${a.contract}` : ''}</Badge> : <Badge>EOA</Badge>)

export function Accounts() {
  const accounts = useStore((s) => s.accounts)
  const labels = useStore((s) => s.labels)
  const chain = useChainState()
  const [state, setState] = useState<{ rows?: Account[]; error?: string }>({})
  useEffect(() => {
    let stale = false
    const all = [...new Set([...accounts, ...Object.keys(labels)].map((a) => a.toLowerCase()))] as Hex[]
    void Promise.all(all.map(loadAccount))
      .then((rows) => !stale && setState({ rows }))
      .catch((e) => !stale && setState({ error: errText(e) }))
    return () => {
      stale = true
    }
  }, [accounts, labels, chain])
  if (state.error) return <div className="pad"><ErrorBox error={`Could not read accounts: ${state.error}`} detail="Check that the node is still reachable in the Node panel." /></div>
  if (!state.rows) return <Empty title="Reading accounts…" />
  if (!state.rows.length) return <Empty title="No known accounts">This node exposes no unlocked accounts. Use Search to inspect any address.</Empty>
  return (
    <div className="chain-scroll">
      <table className="table">
        <thead><tr><th>Account</th><th>Type</th><th className="num">Balance</th><th className="num">Nonce</th></tr></thead>
        <tbody>
          {state.rows.map((a) => (
            <tr key={a.address}>
              <td><Hash value={a.address} /></td>
              <td><Kind a={a} /></td>
              <td className="num nowrap">{eth(a.balance)}</td>
              <td className="num">{a.nonce}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

type Found = { block: RpcBlock; parent?: RpcBlock } | { tx: RpcTx } | { account: Account }

async function find(q: string): Promise<Found> {
  if (isAddress(q, { strict: false })) return { account: await loadAccount(q) }
  let block: RpcBlock | null
  if (/^0x[0-9a-f]{64}$/i.test(q)) {
    const tx = await getTx(q as Hex)
    if (tx) return { tx }
    block = await rpc<RpcBlock | null>('eth_getBlockByHash', q, true)
    if (!block) throw new Error('No transaction or block has this hash on the connected chain.')
  } else {
    if (!/^\d+$/.test(q)) throw new Error('Enter a block number, a 32-byte hash (0x + 64 hex digits) or an address (0x + 40).')
    block = await getBlock(Number(q))
    if (!block) throw new Error(`Block ${q} has not been mined yet.`)
  }
  const n = Number(block.number)
  return { block, parent: n ? (await getBlock(n - 1)) ?? undefined : undefined }
}

export function Search() {
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [state, setState] = useState<{ q?: string; found?: Found; error?: string }>({})
  const chain = useChainState()
  const labels = useStore((s) => s.labels)
  useEffect(() => {
    if (!query) return
    let stale = false
    void find(query)
      .then((found) => !stale && setState({ q: query, found }))
      .catch((e) => !stale && setState({ q: query, error: errText(e) }))
    return () => {
      stale = true
    }
  }, [query, chain])
  const found = state.q === query ? state.found : undefined
  return (
    <div className="pad">
      <form className="row" onSubmit={(e) => { e.preventDefault(); setQuery(text.trim()) }}>
        <div className="grow"><Input mono aria-label="Block number, transaction hash or address" placeholder="Block number, transaction hash or address" value={text} onValue={setText} /></div>
        <Button icon="search" type="submit">Search</Button>
      </form>
      {state.q === query && state.error && <ErrorBox error={state.error} />}
      {!query && <p className="muted">Look up any block, transaction or account on the connected chain.</p>}
      {found && 'block' in found && <BlockDetail block={found.block} parent={found.parent} />}
      {found && 'tx' in found && (
        <>
          <KV rows={[
            ['Transaction', <Hash key="h" value={found.tx.hash} full />],
            ['Block', found.tx.blockNumber ? int(found.tx.blockNumber) : 'pending'],
            ['From', <Hash key="f" value={found.tx.from} />],
            ['To', found.tx.to ? <Hash key="t" value={found.tx.to} /> : 'new contract'],
            ['Function', functionName(found.tx, labels)],
            ['Value', eth(found.tx.value)],
          ]} />
          <div><Button onClick={() => openTx(found.tx.hash)}>Open transaction</Button></div>
        </>
      )}
      {found && 'account' in found && (
        <KV rows={[
          ['Address', <Hash key="a" value={found.account.address} full />],
          ['Type', <Kind key="k" a={found.account} />],
          ['Balance', eth(found.account.balance)],
          ['Nonce', found.account.nonce],
          ['Code size', `${int(found.account.codeSize)} bytes`],
          ['Contract', found.account.codeSize ? found.account.contract ?? 'Not recognised: no known artifact has this runtime code' : '—'],
        ]} />
      )}
    </div>
  )
}
