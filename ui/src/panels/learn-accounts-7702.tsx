// EIP-7702: an ordinary account borrows the code of a contract. The key is made for the experiment,
// signs here in the page, and the transactions go to the node as raw bytes.
import { useState, type ReactNode } from 'react'
import { encodeFunctionData, zeroAddress, type Abi, type Hex } from 'viem'
import { Badge, Button, KV, Note } from '../components/ui'
import { read, receiptOf, rpc } from '../lib/chain'
import { eth, short } from '../lib/format'
import { delegateOf } from './learn-accounts-model'
import { balance, call, chainId, contract, fresh, Go, Log, node, nonceOf, pay, put, type Sent } from './learn-accounts-run'
import { useRun } from './learn-common'
import type { LabView } from './learn-labs'

type Key = ReturnType<typeof fresh>
const E = 10n ** 18n
const Wrap = ({ children }: { children: ReactNode }) => <code className="learn-wrap">{children}</code>
const code = (a: Hex) => rpc<Hex>('eth_getCode', a, 'latest')
const codeSize = (hex: Hex) => (hex.length - 2) / 2

/** A new ordinary account with 5 ETH, and another that will deliver its transactions. */
async function people() {
  const user = fresh(), helper = fresh()
  await pay(user.address, 5n * E)
  await pay(helper.address, E)
  return { user, helper }
}

/** Signs with a key of this page, and waits for the receipt. */
async function raw(from: Key, tx: { to: Hex; data?: Hex; authorizationList?: Awaited<ReturnType<Key['signAuthorization']>>[] }) {
  const price = BigInt(await rpc<Hex>('eth_gasPrice'))
  const signed = await from.signTransaction({
    ...tx, chainId: await chainId(), nonce: await nonceOf(from.address), gas: 1_500_000n,
    maxFeePerGas: price * 2n, maxPriorityFeePerGas: price / 2n, type: tx.authorizationList ? 'eip7702' : 'eip1559',
  } as Parameters<Key['signTransaction']>[0])
  return receiptOf(await rpc<Hex>('eth_sendRawTransaction', signed))
}

/** The account signs an authorisation; somebody else puts it on the chain in a type 4 transaction. */
async function authorise(user: Key, helper: Key, target: Hex, what: string) {
  const authorisation = await user.signAuthorization({ contractAddress: target, chainId: await chainId(), nonce: await nonceOf(user.address) })
  // Sent to the helper itself, so that none of the borrowed code runs yet.
  const receipt = await raw(helper, { to: helper.address, authorizationList: [authorisation] })
  const sent: Sent = { what, ok: receipt.status === '0x1', receipt }
  return { authorisation, sent }
}

const DelegateView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ user: Hex; before: Hex; after: Hex; batcher: Hex; authorisation: Record<string, unknown>; type: number; nonce: number; rows: Sent[] }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    const batcher = await put('Batcher'), { user, helper } = await people()
    const before = await code(user.address)
    const { authorisation, sent } = await authorise(user, helper, batcher.address, 'Helper sends the authorisation')
    const after = await code(user.address)
    const tx = await rpc<{ type: Hex }>('eth_getTransactionByHash', sent.receipt.transactionHash)
    setOut({ user: user.address, before, after, batcher: batcher.address, authorisation, type: Number(tx.type), nonce: await nonceOf(user.address), rows: [sent] })
    onResult({ bytes: String(codeSize(after)) })
  })
  return (
    <div className="stack">
      <Go busy={busy} onClick={go}>Sign and send the authorisation</Go>
      {box}
      {out && (
        <>
          <details open><summary>What the account signed</summary><pre className="output learn-output">{JSON.stringify(out.authorisation, (_, v) => (typeof v === 'bigint' ? String(v) : v), 2)}</pre></details>
          <Log rows={out.rows} />
          <KV rows={[
            ['Transaction type', `${out.type} (set code)`],
            ['Account', <Wrap>{out.user}</Wrap>],
            ['Its code before', out.before === '0x' ? 'None' : <Wrap>{out.before}</Wrap>],
            ['Its code after', <Wrap>{out.after}</Wrap>],
            ['Read as', delegateOf(out.after) ? <>0xef0100, then <Wrap>{delegateOf(out.after)}</Wrap></> : 'Not a delegation'],
            ['The Batcher contract', <Wrap>{out.batcher}</Wrap>],
            ['Its nonce now', String(out.nonce)],
          ]} />
        </>
      )}
    </div>
  )
}

const BatchView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ user: Hex; batcher: Hex; board: Hex; caller: Hex; got: bigint[]; rows: Sent[]; calls: unknown[] }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    const batcher = await put('Batcher'), board = await put('Board'), { user, helper } = await people()
    const { sent } = await authorise(user, helper, batcher.address, 'Delegate to Batcher')
    const to = [fresh().address, fresh().address]
    const calls = [
      { to: to[0], value: E, data: '0x' as Hex }, { to: to[1], value: E, data: '0x' as Hex },
      { to: board.address, value: 0n, data: encodeFunctionData({ abi: board.contract.abi as Abi, functionName: 'poke' }) },
    ]
    const receipt = await raw(user, { to: user.address, data: encodeFunctionData({ abi: contract('Batcher').abi as Abi, functionName: 'execute', args: [calls] }) })
    const caller = await read<Hex>(board, 'lastCaller')
    setOut({ user: user.address, batcher: batcher.address, board: board.address, caller, calls, got: await Promise.all(to.map(balance)), rows: [sent, { what: 'Account calls itself: two payments and a poke', ok: receipt.status === '0x1', receipt }] })
    onResult({ caller: caller.toLowerCase() === user.address.toLowerCase() ? 'account' : 'delegate' })
  })
  const stranger = () => run(async () => {
    const sent = await call('A stranger calls execute on the account', { address: out!.user, contract: contract('Batcher') }, 'execute', [out!.calls], node(1))
    setOut((o) => o && { ...o, rows: [...o.rows, sent] })
  })
  return (
    <div className="stack">
      <Go busy={busy} onClick={go}>Delegate, then batch</Go>
      {box}
      {out && (
        <>
          <Log rows={out.rows} />
          <KV rows={[
            ['Account', <Wrap>{out.user}</Wrap>],
            ['Batcher contract', <Wrap>{out.batcher}</Wrap>],
            ['The board was called by', <Wrap>{out.caller}</Wrap>],
            ['Received', out.got.map((g) => eth(g)).join(', ')],
          ]} />
          <div><Button disabled={busy} onClick={stranger}>Let a stranger use the batch</Button></div>
        </>
      )}
    </div>
  )
}

const RevokeView: LabView = ({ onResult }) => {
  const [out, setOut] = useState<{ before: Hex; after: Hex; nonce: number; rows: Sent[] }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    const batcher = await put('Batcher'), { user, helper } = await people()
    const first = await authorise(user, helper, batcher.address, 'Delegate to Batcher')
    const before = await code(user.address)
    const second = await authorise(user, helper, zeroAddress, 'Delegate to the zero address')
    const after = await code(user.address)
    setOut({ before, after, nonce: await nonceOf(user.address), rows: [first.sent, second.sent] })
    onResult({ bytes: String(codeSize(after)) })
  })
  return (
    <div className="stack">
      <Go busy={busy} onClick={go}>Delegate, then take it back</Go>
      {box}
      {out && (
        <>
          <Log rows={out.rows} />
          <KV rows={[
            ['Code while delegated', <Wrap>{out.before}</Wrap>],
            ['Code afterwards', out.after === '0x' ? 'None: an ordinary account again' : <Wrap>{out.after}</Wrap>],
            ['Its nonce now', `${out.nonce}: one for each authorisation`],
          ]} />
        </>
      )}
    </div>
  )
}

const DangerView: LabView = ({ onResult }) => {
  const [wallet, setWallet] = useState<{ user: Hex; stranger: Hex; took: bigint; holds: bigint; rows: Sent[] }>()
  const [sweep, setSweep] = useState<{ user: Hex; thief: Hex; holds: bigint; took: bigint; rows: Sent[] }>()
  const { busy, run, box } = useRun()
  const sweeper = () => run(async () => {
    const thief = fresh().address, bad = await put('Sweeper', [thief]), { user, helper } = await people()
    const { sent } = await authorise(user, helper, bad.address, 'Delegate to Sweeper')
    const paid = await pay(user.address, E)
    const holds = await balance(user.address)
    setSweep({ user: user.address, thief, holds, took: await balance(thief), rows: [sent, { ...paid, what: 'Somebody sends the account 1 ETH' }] })
    onResult({ left: String(holds / E) })
  })
  const open = () => run(async () => {
    const bad = await put('OpenWallet'), { user, helper } = await people(), stranger = node(2)
    const at = { address: user.address, contract: contract('OpenWallet') }, loot = fresh().address
    const { sent } = await authorise(user, helper, bad.address, 'Delegate to OpenWallet')
    const rows = [sent, await call('A stranger calls init and becomes the owner', at, 'init', [stranger], stranger), await call('The stranger withdraws', at, 'withdraw', [loot], stranger)]
    setWallet({ user: user.address, stranger, took: await balance(loot), holds: await balance(user.address), rows })
  })
  return (
    <div className="stack">
      <Note tone="warning">Both contracts are written to lose money. The accounts are new ones on your local chain.</Note>
      <Go busy={busy} onClick={sweeper}>Sign for a sweeper</Go>
      {sweep && (
        <>
          <Log rows={sweep.rows} />
          <KV rows={[
            ['The account started with', '5 ETH'],
            ['The account holds now', <Badge tone={sweep.holds ? 'good' : 'critical'}>{eth(sweep.holds)}</Badge>],
            [`Thief ${short(sweep.thief)} holds`, eth(sweep.took)],
          ]} />
        </>
      )}
      <div><Button disabled={busy} onClick={open}>Sign for a wallet that anybody can initialise</Button></div>
      {box}
      {wallet && (
        <>
          <Log rows={wallet.rows} />
          <KV rows={[[`The account ${short(wallet.user)} holds now`, eth(wallet.holds)], ['The stranger took', <Badge tone="critical">{eth(wallet.took)}</Badge>]]} />
        </>
      )}
    </div>
  )
}

export const DELEGATION_VIEWS: Record<string, LabView> = { delegate: DelegateView, 'delegate-batch': BatchView, revoke: RevokeView, danger: DangerView }
