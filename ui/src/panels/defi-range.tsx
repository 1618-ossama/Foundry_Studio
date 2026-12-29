import { useState } from 'react'
import { maxUint256, type Hex } from 'viem'
import { LineChart } from '../components/charts'
import { Badge, Button, Field, Input, KV, Section, Select, Stat, Stats } from '../components/ui'
import { deploy, read, write, type Deployed } from '../lib/chain'
import { wad } from '../lib/format'
import { labContract } from '../store'
import { activeLiquidity, efficiency, rangeSwap, type Range } from './defi-curves'
import { parseAmountOr } from './defi-input'
import { e18, log, name, num, SYM, tx, useDefi } from './defi-lab'
import { FEE_BPS, quote, WAD } from './defi-model'
import { defineModule } from './defi-module'
import { attempt, Changes, ModelShell } from './defi-parts'

interface Position { id: number; owner: Hex; liquidity: bigint; sqrtLower: bigint; sqrtUpper: bigint; fees0: bigint; fees1: bigint; amount0: bigint; amount1: bigint }
interface Data { price: bigint; sqrtPrice: bigint; positions: Position[]; trader: [bigint, bigint] }

const LP = 0, TRADER = 1

const range = defineModule<{ main: Deployed }, Data, number, number>({
  name: 'range pool model',
  async deploy(lab, price) {
    const actors = [lab.actors[LP], lab.actors[TRADER]]
    const main = await deploy(labContract('RangePool'), [lab.weth.address, lab.usd.address, FEE_BPS, e18(price)], actors[0], { label: 'Range pool' })
    log('Deploy range pool', main.receipt, actors[0])
    for (const a of actors) {
      await tx(`Mint WETH to ${name(a)}`, lab.weth, 'mint', [a, e18(100)], a)
      await tx(`Mint USD to ${name(a)}`, lab.usd, 'mint', [a, e18(200_000)], a)
      for (const token of [lab.weth, lab.usd]) await tx(`${name(a)} approves the range pool`, token, 'approve', [main.address, maxUint256], a)
    }
    // One position 10% either side of the price, so there is something to trade against.
    await tx(`${name(actors[0])} adds a position`, main, 'addPosition', [(e18(price) * 9n) / 10n, (e18(price) * 11n) / 10n, e18(10), e18(10 * price)], actors[0])
    return { main }
  },
  async read({ main }, lab) {
    const n = (d: Deployed, fn: string, args: unknown[] = []) => read<bigint>(d, fn, args)
    const [price, sqrtPrice, count, t0, t1] = await Promise.all([n(main, 'price'), n(main, 'sqrtPrice'), n(main, 'positionCount'), n(lab.weth, 'balanceOf', [lab.actors[TRADER]]), n(lab.usd, 'balanceOf', [lab.actors[TRADER]])])
    const positions = await Promise.all(Array.from({ length: Number(count) }, async (_, id): Promise<Position> => {
      const [p, [amount0, amount1]] = await Promise.all([read<Omit<Position, 'id' | 'amount0' | 'amount1'>>(main, 'position', [BigInt(id)]), read<[bigint, bigint]>(main, 'amountsOf', [BigInt(id)])])
      return { ...p, id, amount0, amount1 }
    }))
    return { price, sqrtPrice, positions: positions.filter((p) => p.liquidity > 0n), trader: [t0, t1] }
  },
  point: (d) => num(d.price),
})

const toRange = (p: Position): Range => ({ liquidity: num(p.liquidity), sa: num(p.sqrtLower), sb: num(p.sqrtUpper) })
const bound = (sqrt: bigint) => num(sqrt) ** 2

interface Trade { zeroForOne: boolean; amountIn: bigint; used: bigint; out: bigint; full: bigint; before: bigint; after: bigint }

export function RangeTab() {
  const { c, data, history, failed } = range.use()
  const busy = useDefi((s) => s.busy)
  const lab = useDefi((s) => s.lab)
  const [start, setStart] = useState('2000')
  const [low, setLow] = useState('1500')
  const [high, setHigh] = useState('2500')
  const [max0, setMax0] = useState('5')
  const [max1, setMax1] = useState('10000')
  const [direction, setDirection] = useState('sell')
  const [amount, setAmount] = useState('2')
  const [trade, setTrade] = useState<Trade>()
  const [error, setError] = useState<string | null>(null)
  const act = attempt(setError)
  const p0 = Number(start)
  const validStart = Number.isInteger(p0) && p0 >= 10 && p0 <= 100_000
  const [pa, pb, a0, a1] = [low, high, max0, max1].map(parseAmountOr)
  const validRange = pa !== undefined && pb !== undefined && pa < pb
  const zeroForOne = direction === 'sell'
  const amountIn = parseAmountOr(amount)

  let body = null
  if (data && c && lab) {
    const ranges = data.positions.map(toRange)
    const s = num(data.sqrtPrice), price = s * s
    // Reserves of an x*y=k pool worth as much as all open positions, at the same price.
    const total = data.positions.reduce((v, p) => v + (p.amount0 * data.price) / WAD + p.amount1, 0n)
    const virtual1 = total / 2n, virtual0 = data.price ? (virtual1 * WAD) / data.price : 0n
    const full = (x: bigint) => (zeroForOne ? quote(x, virtual0, virtual1) : quote(x, virtual1, virtual0))

    const edges = [...new Set(ranges.flatMap((r) => [r.sa, r.sb]).concat(s))].sort((a, b) => a - b)
    const lo = Math.min(...edges) * 0.95, hi = Math.max(...edges) * 1.05
    const depth: [number, number][] = [lo, ...edges, hi].map((e) => [e * e, activeLiquidity(ranges, e)])

    const size = amountIn ? num(amountIn) : 0
    const top = Math.max(size * 1.2, total ? num(total) / (zeroForOne ? price : 1) : 1)
    const sizes = Array.from({ length: ranges.length ? 40 : 0 }, (_, i) => (top * (i + 1)) / 40)
    // Average price of the trade in USD per WETH, only up to what the ranges can absorb.
    const average = (inAmount: number, out: number) => (zeroForOne ? out / inAmount : inAmount / out)
    const concentrated = sizes.flatMap((x): [number, number][] => {
      const r = rangeSwap(ranges, s, x, zeroForOne)
      return r.out > 0 && r.used >= x * 0.999 ? [[x, average(x, r.out)]] : []
    })
    const constant = sizes.map((x): [number, number] => [x, average(x, num(full(BigInt(Math.round(x * 1e6)) * 10n ** 12n)))])

    const trader = lab.actors[TRADER]
    const swap = () => act(async () => {
      setTrade(undefined)
      setTrade(await range.run('Swapping', async (m) => {
        const before = data.price
        const [, used] = await read<[bigint, bigint]>(m.main, 'swap', [zeroForOne, amountIn!, 0n], trader)
        const [wethIn, usdIn] = [lab.weth, lab.usd].map((t) => () => read<bigint>(t, 'balanceOf', [trader]))
        const [tokenIn, tokenOut] = zeroForOne ? [wethIn, usdIn] : [usdIn, wethIn]
        const [in0, out0] = await Promise.all([tokenIn(), tokenOut()])
        log(`${name(trader)} swaps ${wad(used, 4)} ${SYM[zeroForOne ? 0 : 1]} in the range pool`, await write(m.main, 'swap', [zeroForOne, amountIn!, 0n], trader), trader)
        const [in1, out1] = await Promise.all([tokenIn(), tokenOut()])
        return { zeroForOne, amountIn: amountIn!, used: in0 - in1, out: out1 - out0, full: full(in0 - in1), before, after: await read<bigint>(m.main, 'price') }
      }))
    })

    body = (
      <>
        <Stats>
          <Stat label="Price" value={`${wad(data.price, 4)} USD`} />
          <Stat label="Open positions" value={data.positions.length} />
          <Stat label="Value in the pool" value={`${wad(total, 0)} USD`} />
          <Stat label="Active liquidity" value={activeLiquidity(ranges, s).toLocaleString('en-US', { maximumFractionDigits: 0 })} sub="0 means a swap has to jump a gap" />
        </Stats>
        <div className="defi-scroll">
          <table className="table defi-positions" data-testid="positions">
            <thead><tr><th>Range (USD)</th><th className="num">WETH</th><th className="num">USD</th><th className="num">Fees</th><th>State</th><th className="num">Capital efficiency</th><th /></tr></thead>
            <tbody>
              {data.positions.map((p) => {
                const [a, b] = [bound(p.sqrtLower), bound(p.sqrtUpper)]
                const eff = efficiency(price, a, b)
                return (
                  <tr key={p.id}>
                    <td>{a.toLocaleString('en-US', { maximumFractionDigits: 0 })} to {b.toLocaleString('en-US', { maximumFractionDigits: 0 })}</td>
                    <td className="num">{wad(p.amount0, 4)}</td>
                    <td className="num">{wad(p.amount1, 2)}</td>
                    <td className="num">{wad(p.fees0, 4)} WETH, {wad(p.fees1, 2)} USD</td>
                    <td><Badge tone={eff ? 'good' : 'warning'}>{eff ? 'Earning' : price <= a ? 'Below: all WETH' : 'Above: all USD'}</Badge></td>
                    <td className="num">{eff ? `${eff.toFixed(1)}×` : '—'}</td>
                    <td><Button small disabled={!!busy} aria-label={`Remove position ${p.id}`} onClick={() => act(() => range.run('Removing the position', (m) => tx(`${name(p.owner)} removes a position`, m.main, 'removePosition', [BigInt(p.id)], p.owner)))}>Remove</Button></td>
                  </tr>
                )
              })}
              {!data.positions.length && <tr><td colSpan={7} className="muted">No positions. Add one below.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="cols">
          <Section title={`Add a position (${name(lab.actors[LP])})`}>
            <div className="defi-form">
              <Field label="Lowest price (USD)" error={validRange ? undefined : 'Below the highest price'}><Input value={low} onValue={setLow} inputMode="decimal" /></Field>
              <Field label="Highest price (USD)"><Input value={high} onValue={setHigh} inputMode="decimal" /></Field>
              <Field label="At most (WETH)"><Input value={max0} onValue={setMax0} inputMode="decimal" /></Field>
              <Field label="At most (USD)"><Input value={max1} onValue={setMax1} inputMode="decimal" /></Field>
            </div>
            <p className="muted">The pool takes as much of both, in the range’s proportion, as the two limits allow. A range that does not contain the price takes only one token.</p>
            <div className="row"><Button disabled={!!busy || !validRange || !a0 || !a1} onClick={() => act(() => range.run('Adding a position', (m) => tx(`${name(lab.actors[LP])} adds a position`, m.main, 'addPosition', [pa!, pb!, a0!, a1!], lab.actors[LP])))}>Add position</Button></div>
          </Section>
          <Section title={`Swap (${name(trader)})`}>
            <div className="defi-form">
              <Field label="Direction"><Select value={direction} onValue={(v) => { setDirection(v); setAmount(v === 'sell' ? '2' : '4000'); setTrade(undefined) }} options={[{ value: 'sell', label: 'WETH to USD' }, { value: 'buy', label: 'USD to WETH' }]} /></Field>
              <Field label={`Amount (${SYM[zeroForOne ? 0 : 1]})`} error={amount && !amountIn ? 'Enter a positive number' : undefined}><Input value={amount} onValue={setAmount} inputMode="decimal" /></Field>
            </div>
            <div className="row"><Button kind="primary" icon="play" disabled={!!busy || !amountIn || !data.positions.length} onClick={swap}>Swap in ranges</Button></div>
            {trade && (
              <div className="stack" data-testid="range-result">
                <KV rows={[
                  ['Paid', `${wad(trade.used, 4)} ${SYM[trade.zeroForOne ? 0 : 1]}${trade.used < trade.amountIn ? ' (the ranges ran out; the rest was not taken)' : ''}`],
                  ['Received', `${wad(trade.out, 6)} ${SYM[trade.zeroForOne ? 1 : 0]}`],
                  ['x*y=k of the same value', `${wad(trade.full, 6)} ${SYM[trade.zeroForOne ? 1 : 0]}`],
                ]} />
                <Changes rows={[['Price (USD)', wad(trade.before, 4), wad(trade.after, 4)]]} />
              </div>
            )}
          </Section>
        </div>
        <div className="cols defi-divided">
          <Section title="Liquidity at each price">
            <LineChart height={210} xLabel="Price (USD per WETH)" yLabel="Active liquidity" yMin={0} yMax={Math.max(...depth.map((q) => q[1])) * 1.3 || 1} series={[{ name: 'Liquidity', slot: 0, points: ranges.length ? depth : [], step: true, area: true }]}
              markers={ranges.length ? [{ x: price, y: activeLiquidity(ranges, s), label: 'price', slot: 2 }] : []} />
          </Section>
          <Section title="Average price against trade size">
            <LineChart height={210} xLabel={`${SYM[zeroForOne ? 0 : 1]} sold`} series={ranges.length ? [{ name: 'Concentrated', slot: 0, points: concentrated }, { name: 'x*y=k, same value', slot: 1, points: constant }] : []} />
            <p className="muted">USD per WETH, fee included. The concentrated line stops where its ranges run out. The constant-product pool is computed with the lab pool’s formula, not deployed.</p>
          </Section>
          <Section title="Price after each action">
            <LineChart height={210} x={(v) => String(Math.round(v))} xLabel="Action" series={[{ name: 'USD per WETH', slot: 0, step: true, points: history.map((h, i): [number, number] => [i, h.value]) }]} />
          </Section>
        </div>
      </>
    )
  }

  return (
    <ModelShell
      intro="With concentrated liquidity a provider chooses a price range. Inside it the position trades like a much larger pool; outside it, it holds only one token and earns nothing."
      simplified="at most 16 positions looped over instead of indexed by ticks, any price can bound a range, positions cannot be transferred, and fees are paid out only on removal."
      deployed={!!c && !!data} failed={failed} error={error} invalid={!validStart}
      onDeploy={() => act(async () => { setTrade(undefined); await range.deploy(p0) })}
      params={<Field label="Starting price (USD per WETH)" error={validStart ? undefined : 'A whole number from 10 to 100,000'}><Input value={start} onValue={setStart} inputMode="numeric" /></Field>}>
      {body}
    </ModelShell>
  )
}
