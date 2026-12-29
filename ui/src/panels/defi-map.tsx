import { useState } from 'react'
import { Graph, type GEdge, type GNode } from '../components/Graph'
import { Hash, KV, Section } from '../components/ui'
import { compact, wad } from '../lib/format'
import { name, num, SYM, useDefi } from './defi-lab'
import { loanToValue, spot, valueAt, WAD } from './defi-model'

const ZERO = '0x0000000000000000000000000000000000000000'

export function MapTab() {
  const { lab, data, activity } = useDefi()
  const [selected, setSelected] = useState<string | null>(null)
  if (!lab || !data) return null

  const low = (a: string) => a.toLowerCase()
  const price = spot(data.reserve0, data.reserve1)
  const debt = data.actors.reduce((s, a) => s + a.debt, 0n)
  const pool = low(lab.amm.address), lending = low(lab.lending.address), oracle = low(lab.oracle.address)
  const tokens = [low(lab.weth.address), low(lab.usd.address)]

  const nodes: GNode[] = [
    ...data.actors.map((a): GNode => ({ id: low(a.address), kind: 'Account', title: name(a.address), lines: [`${wad(a.weth, 2)} WETH`, `${wad(a.usd, 0)} USD`], tone: a.hf !== undefined && a.hf < WAD ? 'critical' : undefined, width: 140 })),
    ...tokens.map((t, i): GNode => ({ id: t, kind: 'Token', title: SYM[i], lines: [`supply ${wad(i ? data.supply1 : data.supply0, 0)}`], tone: 'yellow', width: 140 })),
    { id: oracle, kind: 'Oracle', title: `${wad(data.price)} USD`, lines: ['per WETH'], tone: 'magenta', width: 140 },
    { id: pool, kind: 'AMM pool', title: `1 WETH = ${wad(price)} USD`, lines: [`${wad(data.reserve0)} WETH`, `${wad(data.reserve1, 0)} USD`], tone: 'blue', width: 200 },
    { id: lending, kind: 'Lending market', title: `${wad(debt, 0)} USD lent`, lines: [`${wad(data.lendingWeth)} WETH collateral`, `${wad(data.lendingUsd, 0)} USD available`], tone: 'aqua', width: 200 },
  ]

  // One edge per pair, always drawn account/token -> contract, with the last transaction's transfers
  // described on it, so the layout does not flip with the direction money moved.
  const edges = new Map<string, GEdge>()
  const edge = (from: string, to: string, e: Partial<GEdge>) => edges.set(`${from}>${to}`, { ...edges.get(`${from}>${to}`), from, to, ...e })
  edge(tokens[0], pool, { dashed: true })
  edge(tokens[1], pool, { dashed: true })
  edge(tokens[1], lending, { dashed: true })
  edge(oracle, lending, { label: 'price', tone: 'muted' })
  for (const a of data.actors) {
    if (a.shares > 0n) edge(low(a.address), pool, { label: 'liquidity', dashed: true, tone: 'blue' })
    if (a.collateral > 0n || a.debt > 0n) edge(low(a.address), lending, { label: 'position', dashed: true, tone: 'aqua' })
  }
  const last = activity.at(-1)
  const contracts = [pool, lending]
  const words = new Map<string, string[]>()
  // Contracts of the other models are not on this map, and neither are transfers with them.
  const known = new Set([ZERO, ...nodes.map((n) => n.id)])
  for (const f of last?.flows ?? []) {
    const from = low(f.from), to = low(f.to)
    if (!known.has(from) || !known.has(to)) continue
    const amount = `${compact(num(f.amount))} ${SYM[f.token]}`
    const [a, b, text] = from === ZERO ? [tokens[f.token], to, `mints ${amount}`]
      : contracts.includes(to) ? [from, to, `pays ${amount}`]
      : contracts.includes(from) ? [to, from, `gets ${amount}`]
      : [from, to, amount]
    words.set(`${a}>${b}`, [...(words.get(`${a}>${b}`) ?? []), text])
    edge(a, b, {})
  }
  for (const [key, w] of words) {
    const [a, b] = key.split('>')
    edge(a, b, { label: w.join(', '), active: true, dashed: false })
  }
  if (last?.events.some((e) => e.includes('PriceUpdated'))) edge(oracle, lending, { label: 'new price', active: true })

  const actor = data.actors.find((a) => low(a.address) === selected)
  const detail: [string, React.ReactNode][] | null = actor
    ? [
        ['Address', <Hash value={actor.address} full label={false} />],
        ['WETH', wad(actor.weth, 4)], ['USD', wad(actor.usd)],
        ['Pool share', data.totalShares ? `${wad((actor.shares * 100n * WAD) / data.totalShares)}%` : '0%'],
        ['Collateral', `${wad(actor.collateral, 4)} WETH`], ['Debt', `${wad(actor.debt)} USD`],
        ['Health factor', actor.hf === undefined ? 'No debt' : wad(actor.hf, 3)],
      ]
    : selected === pool
      ? [['Address', <Hash value={lab.amm.address} full label={false} />], ['Reserve WETH', wad(data.reserve0, 4)], ['Reserve USD', wad(data.reserve1)], ['Spot price', `${wad(price, 4)} USD`], ['Total value', `${wad(valueAt(data.reserve0, data.reserve1, price), 0)} USD`], ['Shares', wad(data.totalShares)], ['Fee', '0.30%']]
      : selected === lending
        ? [['Address', <Hash value={lab.lending.address} full label={false} />], ['Collateral held', `${wad(data.lendingWeth, 4)} WETH`], ['USD available', wad(data.lendingUsd)], ['Total debt', `${wad(debt)} USD`], ['Loan-to-value, overall', `${(loanToValue(data.lendingWeth, debt, data.price) * 100 || 0).toFixed(1)}%`], ['Limits', 'Borrow to 75%, liquidate at 80%, 5% bonus, 5% APR']]
        : selected === oracle
          ? [['Address', <Hash value={lab.oracle.address} full label={false} />], ['Price', `${wad(data.price, 4)} USD per WETH`], ['Controlled by', 'You: the Lending tab sets it']]
          : tokens.includes(selected ?? '')
            ? [['Address', <Hash value={selected === tokens[0] ? lab.weth.address : lab.usd.address} full label={false} />], ['Total supply', wad(selected === tokens[0] ? data.supply0 : data.supply1)], ['Decimals', '18'], ['Minting', 'Open to anyone (test token)']]
            : null

  return (
    <div className="defi-map">
      <div className="defi-canvas"><Graph nodes={nodes} edges={[...edges.values()]} selected={selected} onSelect={setSelected} /></div>
      <div className="defi-detail">
        {detail ? (
          <Section title={nodes.find((n) => n.id === selected)!.kind === 'Account' ? name(selected!) : nodes.find((n) => n.id === selected)!.kind!}><KV rows={detail} /></Section>
        ) : (
          <p className="muted">{last ? <>Highlighted: transfers in the last transaction, “{last.label}”.</> : 'Transfers from the last transaction are highlighted.'} Select a node for its state.</p>
        )}
      </div>
    </div>
  )
}
