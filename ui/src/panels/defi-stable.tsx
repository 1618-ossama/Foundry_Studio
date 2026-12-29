import { useState } from 'react'
import { maxUint256 } from 'viem'
import { LineChart } from '../components/charts'
import { Button, Field, Input, KV, Section, Select, Stat, Stats } from '../components/ui'
import { deploy, read, write, type Deployed } from '../lib/chain'
import { wad } from '../lib/format'
import { labContract } from '../store'
import { invariantD, otherReserve, STABLE_FEE_BPS, stableQuote } from './defi-curves'
import { parseAmountOr, percent } from './defi-input'
import { e18, log, name, num, tx, useDefi } from './defi-lab'
import { quote, WAD } from './defi-model'
import { defineModule } from './defi-module'
import { attempt, Changes, ModelShell } from './defi-parts'

interface Contracts { main: Deployed; cp: Deployed; dai: Deployed; usdc: Deployed; amp: bigint }
type Pair = [bigint, bigint]
interface Data { stable: Pair; cp: Pair; trader: Pair }

const TRADER = 1
const COINS = ['DAI', 'USDC'] as const

const stable = defineModule<Contracts, Data, { stable: number; cp: number }, { amp: number; size: number }>({
  name: 'stable-swap model',
  async deploy(lab, { amp, size }) {
    const [alice] = lab.actors
    const trader = lab.actors[TRADER]
    const dai = await deploy(labContract('Token'), ['Dai', 'DAI'], alice, { label: 'DAI' })
    const usdc = await deploy(labContract('Token'), ['USD Coin', 'USDC'], alice, { label: 'USDC' })
    const main = await deploy(labContract('StableSwap'), [dai.address, usdc.address, BigInt(amp), STABLE_FEE_BPS], alice, { label: 'Stable pool' })
    const cp = await deploy(labContract('Amm'), [dai.address, usdc.address, STABLE_FEE_BPS], alice, { label: 'Stable CP pool' })
    for (const [d, label] of [[dai, 'Deploy DAI'], [usdc, 'Deploy USDC'], [main, 'Deploy stable pool'], [cp, 'Deploy constant-product pool']] as const) log(label, d.receipt, alice)
    for (const token of [dai, usdc]) {
      await tx(`Mint to ${name(alice)}`, token, 'mint', [alice, e18(size * 2)], alice)
      await tx(`Mint to ${name(trader)}`, token, 'mint', [trader, e18(size * 2)], alice)
      for (const pool of [main, cp]) {
        await tx(`${name(alice)} approves`, token, 'approve', [pool.address, maxUint256], alice)
        await tx(`${name(trader)} approves`, token, 'approve', [pool.address, maxUint256], trader)
      }
    }
    for (const pool of [main, cp]) await tx('Seed pool', pool, 'addLiquidity', [e18(size), e18(size)], alice)
    return { main, cp, dai, usdc, amp: BigInt(amp) }
  },
  async read(c, lab) {
    const n = (d: Deployed, fn: string, args: unknown[] = []) => read<bigint>(d, fn, args)
    const who = lab.actors[TRADER]
    const [s0, s1, c0, c1, t0, t1] = await Promise.all([n(c.main, 'reserve0'), n(c.main, 'reserve1'), n(c.cp, 'reserve0'), n(c.cp, 'reserve1'), n(c.dai, 'balanceOf', [who]), n(c.usdc, 'balanceOf', [who])])
    return { stable: [s0, s1], cp: [c0, c1], trader: [t0, t1] }
  },
  point: (d) => ({ stable: num(d.stable[0]), cp: num(d.cp[0]) }),
})

interface Trade { from: 0 | 1; amount: bigint; stable: bigint; cp: bigint; before: Data; after: Data }

/** The same trade in both pools. */
const swapBoth = (from: 0 | 1, amount: bigint, before: Data) =>
  stable.run('Swapping in both pools', async (c, lab): Promise<Trade> => {
    const who = lab.actors[TRADER]
    const out = from === 0 ? c.usdc : c.dai
    const balance = () => read<bigint>(out, 'balanceOf', [who])
    const got: bigint[] = []
    for (const [pool, label] of [[c.main, 'stable pool'], [c.cp, 'constant-product pool']] as const) {
      const start = await balance()
      log(`${name(who)} swaps ${wad(amount)} ${COINS[from]} in the ${label}`, await write(pool, 'swap', [from === 0, amount, 0n], who), who)
      got.push((await balance()) - start)
    }
    const n = (d: Deployed, fn: string, args: unknown[] = []) => read<bigint>(d, fn, args)
    const [s0, s1, c0, c1, t0, t1] = await Promise.all([n(c.main, 'reserve0'), n(c.main, 'reserve1'), n(c.cp, 'reserve0'), n(c.cp, 'reserve1'), n(c.dai, 'balanceOf', [who]), n(c.usdc, 'balanceOf', [who])])
    return { from, amount, stable: got[0], cp: got[1], before, after: { stable: [s0, s1], cp: [c0, c1], trader: [t0, t1] } }
  })

const units = (v: number) => BigInt(Math.round(v)) * WAD

export function StableTab() {
  const { c, data, failed } = stable.use()
  const busy = useDefi((s) => s.busy)
  const [ampText, setAmp] = useState('100')
  const [sizeText, setSize] = useState('1000000')
  const [from, setFrom] = useState('0')
  const [amount, setAmount] = useState('100000')
  const [trade, setTrade] = useState<Trade>()
  const [error, setError] = useState<string | null>(null)
  const act = attempt(setError)
  const amp = Number(ampText), size = Number(sizeText)
  const validAmp = Number.isInteger(amp) && amp >= 1 && amp <= 1_000_000
  const validSize = Number.isInteger(size) && size >= 1000 && size <= 1_000_000_000
  const amountIn = parseAmountOr(amount)
  const side = from === '0' ? 0 : 1

  let body = null
  if (data && c) {
    const [x, y] = data.stable
    const d = invariantD(x, y, c.amp)
    const whole = num(x)
    // The curve y(x) of each pool through its own reserves.
    const xs = Array.from({ length: 49 }, (_, i) => num(d) * (0.04 + (i * 0.92) / 48))
    const k = num(data.cp[0]) * num(data.cp[1])
    // Points above the chart are left out, not clipped into a flat line.
    const top = num(d) * 1.2
    const curve = xs.map((v): [number, number] => [v, num(otherReserve(units(v), d, c.amp))]).filter((q) => q[1] <= top)
    const product = xs.map((v): [number, number] => [v, k / v]).filter((q) => q[1] <= top)
    const [rIn, rOut] = [data.stable[side], data.stable[1 - side]]
    const [cpIn, cpOut] = [data.cp[side], data.cp[1 - side]]
    const sizes = Array.from({ length: 40 }, (_, i) => (num(rOut) * 1.1 * (i + 1)) / 40)
    const per = (f: (v: bigint) => bigint) => sizes.map((v): [number, number] => [v, num(f(units(v))) / Math.round(v)])
    body = (
      <>
        <Stats>
          <Stat label="Stable pool" value={`${wad(x, 0)} DAI`} sub={`${wad(y, 0)} USDC`} />
          <Stat label="Constant-product pool" value={`${wad(data.cp[0], 0)} DAI`} sub={`${wad(data.cp[1], 0)} USDC`} />
          <Stat label="Invariant D" value={wad(d, 0)} />
          <Stat label="Amplification A" value={String(c.amp)} />
        </Stats>
        <div className="cols">
          <Section title={`The same trade in both (${name(useDefi.getState().lab!.actors[TRADER])})`}>
            <div className="defi-form">
              <Field label="Sell"><Select value={from} onValue={(v) => { setFrom(v); setTrade(undefined) }} options={[{ value: '0', label: 'DAI for USDC' }, { value: '1', label: 'USDC for DAI' }]} /></Field>
              <Field label={`Amount (${COINS[side]})`} hint={`Balance ${wad(data.trader[side], 0)}`} error={amount && !amountIn ? 'Enter a positive number' : undefined}><Input value={amount} onValue={setAmount} inputMode="decimal" /></Field>
            </div>
            <KV rows={[
              ['Stable pool quote', amountIn ? <strong data-testid="stable-quote">{wad(stableQuote(amountIn, rIn, rOut, c.amp), 2)}</strong> : '—'],
              ['x*y=k quote', amountIn ? <strong data-testid="cp-quote">{wad(quote(amountIn, cpIn, cpOut, STABLE_FEE_BPS), 2)}</strong> : '—'],
              ['Fee in both', '0.04%'],
            ]} />
            <div className="row"><Button kind="primary" icon="play" disabled={!!busy || !amountIn || amountIn > data.trader[side]} onClick={() => act(async () => { setTrade(undefined); setTrade(await swapBoth(side, amountIn!, data)) })}>Swap in both</Button></div>
            {trade && (
              <div className="stack" data-testid="stable-result">
                <p>Stable pool paid {wad(trade.stable, 2)} {COINS[1 - trade.from]}, constant product {wad(trade.cp, 2)}: {percent(Number(((trade.stable - trade.cp) * 1_000_000n) / trade.amount) / 1e6)} of the amount more.</p>
                <Changes rows={[
                  ['Stable pool DAI', wad(trade.before.stable[0], 0), wad(trade.after.stable[0], 0)],
                  ['Stable pool USDC', wad(trade.before.stable[1], 0), wad(trade.after.stable[1], 0)],
                  ['x*y=k pool DAI', wad(trade.before.cp[0], 0), wad(trade.after.cp[0], 0)],
                  ['x*y=k pool USDC', wad(trade.before.cp[1], 0), wad(trade.after.cp[1], 0)],
                ]} />
              </div>
            )}
          </Section>
          <Section title="The two curves">
            <LineChart height={240} xLabel="DAI reserve" yMax={top} yMin={0}
              series={[{ name: 'Stable swap', slot: 0, points: curve }, { name: 'x*y=k', slot: 1, points: product }]}
              markers={[{ x: whole, y: num(y), label: 'stable', slot: 0 }, ...(data.cp[1] !== y ? [{ x: num(data.cp[0]), y: num(data.cp[1]), label: ' ', slot: 1 }] : [])]} />
            <p className="muted">USDC reserve. The stable curve runs almost straight, x + y = D, until one side is nearly empty.</p>
          </Section>
          <Section title="Received per coin sold">
            <LineChart height={240} xLabel={`${COINS[side]} sold`} y={(v) => v.toFixed(3)} yMin={0} yMax={1.05}
              series={[{ name: 'Stable swap', slot: 0, points: per((v) => stableQuote(v, rIn, rOut, c.amp)) }, { name: 'x*y=k', slot: 1, points: per((v) => quote(v, cpIn, cpOut, STABLE_FEE_BPS)) }]} />
          </Section>
        </div>
      </>
    )
  }

  return (
    <ModelShell
      intro="Two coins that should both be worth a dollar need little price movement. The stable-swap curve mixes a straight line with x*y=k; here the same trade runs against both curves."
      simplified="two coins with 18 decimals, a fixed amplification, and liquidity only in the pool’s own proportion."
      deployed={!!c && !!data} failed={failed} error={error} invalid={!validAmp || !validSize}
      onDeploy={() => act(async () => { setTrade(undefined); await stable.deploy({ amp, size }) })}
      params={
        <>
          <Field label="Amplification A" error={validAmp ? undefined : 'A whole number from 1 to 1,000,000'}><Input value={ampText} onValue={setAmp} inputMode="numeric" /></Field>
          <Field label="Coins of each in each pool" error={validSize ? undefined : 'From 1,000 to 1,000,000,000'}><Input value={sizeText} onValue={setSize} inputMode="numeric" /></Field>
        </>
      }>
      {body}
    </ModelShell>
  )
}
