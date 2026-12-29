import { useState } from 'react'
import { toHex, type Hex } from 'viem'
import { Badge, Button, Empty, ErrorBox, Hash, NeedsNode, Section } from '../components/ui'
import { ensureNode, getBlock, getTx, rpc, send } from '../lib/chain'
import { errText, eth } from '../lib/format'
import { get, openTx, useStore } from '../store'

const DEPTH = 3
interface Row { number: number; hash: Hex; txs: Hex[] }
interface Run { url: string | null; before: Row[]; after?: Row[]; dropped?: Hex[]; balances: { name: string; before: bigint; after?: bigint }[]; addresses: Hex[] }

const balance = async (a: Hex) => BigInt(await rpc<Hex>('eth_getBalance', a, 'latest'))
const rows = (numbers: number[]) =>
  Promise.all(numbers.map(async (number) => {
    const b = (await getBlock(number, false))!
    return { number, hash: b.hash, txs: b.transactions as unknown as Hex[] }
  }))

export function Reorg() {
  const running = useStore((s) => s.node.running)
  const url = useStore((s) => s.node.url)
  const [stored, setRun] = useState<Run>()
  const [error, setError] = useState('')
  const run = stored?.url === url ? stored : undefined

  const guarded = (f: () => Promise<void>) => async () => {
    setError('')
    try {
      await f()
    } catch (e) {
      setError(errText(e))
    }
  }

  const mine = guarded(async () => {
    await ensureNode()
    if (!(await rpc<boolean>('anvil_getAutomine'))) throw new Error('Automine is off, so transactions would not get one block each. Turn it on in the Node panel.')
    const [alice, bob, carol] = get().accounts
    if (!carol) throw new Error('This experiment needs three unlocked accounts.')
    const balances = [{ name: 'Bob', before: await balance(bob) }, { name: 'Carol', before: await balance(carol) }]
    const numbers: number[] = []
    for (let i = 0; i < DEPTH; i++) numbers.push(Number((await send({ from: alice, to: bob, value: toHex(10n ** 18n) })).blockNumber))
    setRun({ url: get().node.url, before: await rows(numbers), balances, addresses: [bob, carol] })
  })

  const reorg = guarded(async () => {
    const [alice, , carol] = get().accounts
    const latest = Number(await rpc<Hex>('eth_blockNumber'))
    const top = run!.before[DEPTH - 1].number
    if (latest !== top || (await getBlock(top, false))!.hash !== run!.before[DEPTH - 1].hash) throw new Error('Other blocks were mined since. Mine the three blocks again.')
    // The replacement chain pays Carol once, in its first block, and nothing else.
    await rpc('anvil_reorg', DEPTH, [[{ from: alice, to: carol, value: toHex(10n ** 18n) }, 0]])
    const after = await rows(run!.before.map((r) => r.number))
    const dropped: Hex[] = []
    for (const hash of run!.before.flatMap((r) => r.txs)) if (!(await getTx(hash))?.blockNumber) dropped.push(hash)
    const balances = await Promise.all(run!.balances.map(async (b, i) => ({ ...b, after: await balance(run!.addresses[i]) })))
    setRun({ ...run!, after, dropped, balances })
  })

  const tx = (hash: Hex) => <button key={hash} type="button" className="hash" title={`Open ${hash}`} onClick={() => openTx(hash)}>{hash.slice(0, 10)}…</button>
  return (
    <Section title="Real reorg on Anvil">
      {!running ? <NeedsNode why="This part is not a model: it rewrites blocks on a local Anvil chain." onStart={ensureNode} /> : (
        <>
          <p className="muted">Not a model. Alice pays Bob 1 ETH in each of {DEPTH} blocks, then <code>anvil_reorg</code> replaces those blocks with a history in which Alice paid Carol once. This permanently rewrites the chain of the connected node.</p>
          <div className="row">
            <Button kind={run && !run.after ? undefined : 'primary'} icon="layers" onClick={mine}>Mine {DEPTH} blocks</Button>
            <Button kind={run && !run.after ? 'primary' : undefined} icon="swap" disabled={!run || !!run.after} onClick={reorg}>Reorg them</Button>
          </div>
          {error && <ErrorBox error={error} />}
          {!run ? <Empty title="Nothing mined yet">Mine the blocks to record their hashes.</Empty> : (
            <>
              <div className="consensus-scroll">
                <table className="table">
                  <thead><tr><th>Block</th><th>Hash before</th><th>Transactions before</th>{run.after && <><th>Hash after</th><th>Transactions after</th></>}</tr></thead>
                  <tbody>
                    {run.before.map((r, i) => {
                      const now = run.after?.[i]
                      return (
                        <tr key={r.number}>
                          <td>{r.number}</td>
                          <td><Hash value={r.hash} label={false} /></td>
                          <td>{r.txs.map((h) => <div key={h}>{run.dropped?.includes(h) ? <><span className="hash">{h.slice(0, 10)}…</span> <Badge tone="critical">dropped</Badge></> : tx(h)}</div>)}</td>
                          {now && <>
                            <td><Hash value={now.hash} label={false} /> <Badge tone={now.hash === r.hash ? 'neutral' : 'warning'}>{now.hash === r.hash ? 'same' : 'changed'}</Badge></td>
                            <td>{now.txs.length ? now.txs.map((h) => <div key={h}>{tx(h)} {!r.txs.includes(h) && <Badge tone="info">new</Badge>}</div>) : <span className="muted">empty block</span>}</td>
                          </>}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {run.after && run.balances.map((b) => (
                <div key={b.name}>{b.name}: {eth(b.before)} before the payments, <strong>{eth(b.after!)}</strong> after the reorg.</div>
              ))}
            </>
          )}
        </>
      )}
    </Section>
  )
}
