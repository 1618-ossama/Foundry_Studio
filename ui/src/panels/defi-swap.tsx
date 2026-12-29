import { useEffect, useState } from 'react'
import type { Hex } from 'viem'
import { LineChart } from '../components/charts'
import { Badge, Button, ErrorBox, Field, Input, KV, Section, Select, Slider, Stat, Stats } from '../components/ui'
import { errText, wad } from '../lib/format'
import { addLiquidity, e18, name, num, quoteOnChain, randomTrades, removeLiquidity, sandwich, swap, SYM, useDefi, type Sandwich } from './defi-lab'
import { fee, priceImpact, spot, withSlippage } from './defi-model'
import { parseAmountOr, percent } from './defi-input'

export function SwapTab() {
  const { lab, data, busy } = useDefi()
  const [zeroForOne, setDirection] = useState(true)
  const [trader, setTrader] = useState(1)
  const [amount, setAmount] = useState('5')
  const [slippage, setSlippage] = useState('0.5')
  const [quoted, setQuoted] = useState<{ key: string; out: bigint }>()
  const [result, setResult] = useState<{ quoted: bigint; out: bigint; zeroForOne: boolean }>()
  const [error, setError] = useState<string | null>(null)

  const amountIn = parseAmountOr(amount)
  const tolerance = Number(slippage)
  const validSlippage = slippage.trim() !== '' && tolerance >= 0 && tolerance <= 100
  const key = `${zeroForOne}:${amountIn}:${data?.reserve0}:${data?.reserve1}`

  useEffect(() => {
    let live = true
    if (lab && amountIn && !busy) quoteOnChain(zeroForOne, amountIn).then((out) => live && setQuoted({ key, out }), () => {})
    return () => { live = false }
    // `key` covers everything the quote depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, lab, busy])

  if (!lab || !data) return null
  const who = data.actors[trader].address
  const [sym, outSym] = zeroForOne ? SYM : [SYM[1], SYM[0]]
  const [reserveIn, reserveOut] = zeroForOne ? [data.reserve0, data.reserve1] : [data.reserve1, data.reserve0]
  const balance = zeroForOne ? data.actors[trader].weth : data.actors[trader].usd
  const out = quoted?.key === key ? quoted.out : undefined
  const sliderMax = Math.max(1, Math.floor(Math.min(num(balance), num(reserveIn) / 2)))

  // The curve x·y = k around the current point. A real swap keeps its fee, so k grows slightly.
  const x0 = num(data.reserve0), k = x0 * num(data.reserve1)
  const nextX = amountIn && out !== undefined ? num(data.reserve0 + (zeroForOne ? amountIn : -out)) : undefined
  const nextY = amountIn && out !== undefined ? num(data.reserve1 + (zeroForOne ? -out : amountIn)) : undefined
  const lo = Math.min(x0 * 0.7, (nextX ?? x0) * 0.9), hi = Math.max(x0 * 1.45, (nextX ?? x0) * 1.1)
  const curve = Array.from({ length: x0 ? 61 : 0 }, (_, i): [number, number] => { const x = lo + ((hi - lo) * i) / 60; return [x, k / x] })

  const run = async () => {
    setError(null)
    try {
      setResult(await swap(who, zeroForOne, amountIn!, tolerance))
    } catch (e) {
      setResult(undefined)
      setError(errText(e))
    }
  }

  return (
    <div className="pad">
      <div className="cols">
        <Section title="Swap">
          <div className="defi-form">
            <Field label="Direction">
              <Select value={zeroForOne ? '0' : '1'} onValue={(v) => { setDirection(v === '0'); setAmount(v === '0' ? '5' : '10000'); setResult(undefined); setError(null) }}
                options={[{ value: '0', label: 'WETH to USD' }, { value: '1', label: 'USD to WETH' }]} />
            </Field>
            <Field label="Trader">
              <Select value={String(trader)} onValue={(v) => setTrader(Number(v))} options={data.actors.map((a, i) => ({ value: String(i), label: name(a.address) }))} />
            </Field>
            <Field label={`Amount (${sym})`} hint={`Balance ${wad(balance, 4)}`} error={amount && amountIn === undefined ? 'Enter a positive number' : undefined}>
              <Input value={amount} onValue={setAmount} inputMode="decimal" />
            </Field>
            <Field label="Slippage tolerance (%)" error={validSlippage ? undefined : 'Between 0 and 100'}><Input value={slippage} onValue={setSlippage} inputMode="decimal" /></Field>
          </div>
          <Slider aria-label="Swap amount" min={0} max={sliderMax} step={sliderMax > 1000 ? 100 : 0.5} value={amountIn ? num(amountIn) : 0} onValue={(v) => setAmount(String(v))} />
          <KV rows={[
            ['Quote', out === undefined ? '—' : <strong data-testid="quote">{wad(out, 6)} {outSym}</strong>],
            ['Minimum received', out === undefined || !validSlippage ? '—' : `${wad(withSlippage(out, tolerance), 6)} ${outSym}`],
            ['Price impact', amountIn ? percent(priceImpact(amountIn, reserveIn)) : '—'],
            ['Fee (0.30%)', amountIn ? `${wad(fee(amountIn), 6)} ${sym}` : '—'],
            ['Effective price', amountIn && out ? `${wad(zeroForOne ? spot(amountIn, out) : spot(out, amountIn))} USD per WETH` : '—'],
          ]} />
          <div className="row"><Button kind="primary" icon="play" disabled={!!busy || !amountIn || !validSlippage || reserveOut === 0n} onClick={run}>Execute swap</Button></div>
          {error && <ErrorBox error={error} />}
          {result && (
            <div className="row" data-testid="swap-result">
              <Badge tone={result.out === result.quoted ? 'good' : 'warning'}>{result.out === result.quoted ? 'Matched the quote' : 'Differs from the quote'}</Badge>
              <span>Received {wad(result.out, 6)} {SYM[result.zeroForOne ? 1 : 0]}; quoted {wad(result.quoted, 6)}</span>
            </div>
          )}
        </Section>
        <Section title="Constant-product curve">
          <LineChart height={240} xLabel="WETH reserve" series={[{ name: 'USD reserve on x·y = k', slot: 0, points: curve }]}
            markers={!x0 ? [] : [{ x: x0, y: k / x0, label: 'now', slot: 2 }, ...(nextX !== undefined && nextY !== undefined ? [{ x: nextX, y: nextY, label: 'after', slot: 1 }] : [])]} />
          <Stats>
            <Stat label="Spot price" value={`${wad(spot(data.reserve0, data.reserve1))} USD`} />
            <Stat label="WETH reserve" value={wad(data.reserve0)} />
            <Stat label="USD reserve" value={wad(data.reserve1, 0)} />
          </Stats>
        </Section>
      </div>
      <Market trader={trader} />
      <SandwichSim victim={who} zeroForOne={zeroForOne} balance={balance} attackerBalance={data.actors[data.actors[4].address === who ? 3 : 4][zeroForOne ? 'weth' : 'usd']} />
    </div>
  )
}

const e6 = (v: number) => BigInt(Math.round(v * 1e6)) * 10n ** 12n

function Market({ trader }: { trader: number }) {
  const { data, history, hold, busy } = useDefi()
  const [amount0, setAmount0] = useState('10')
  const [share, setShare] = useState('50')
  const [count, setCount] = useState('10')
  const [seed, setSeed] = useState('1')
  if (!data) return null
  const provider = data.actors[trader]
  const price = spot(data.reserve0, data.reserve1)
  const add = parseAmountOr(amount0)
  const n = Number(count)
  // Show the selected trader's position if they have one, otherwise the seeder's.
  const shown = hold[provider.address] ? provider : data.actors[0]
  const points = history.flatMap((p, i) => (p.providers[shown.address] ? [{ i, ...p.providers[shown.address] }] : []))
  const latest = points.at(-1)
  return (
    <div className="cols defi-divided">
      <Section title="Liquidity and market activity">
        <p className="muted">{name(provider.address)} owns {data.totalShares ? percent(Number((provider.shares * 1_000_000n) / data.totalShares) / 1e6) : '0%'} of the pool. Change the trader above to act as someone else.</p>
        <div className="row end">
          <Field label="Add (WETH)" hint={add ? `plus ${wad((add * price) / e18(1))} USD` : undefined}><Input value={amount0} onValue={setAmount0} inputMode="decimal" /></Field>
          <Button disabled={!!busy || !add} onClick={() => addLiquidity(provider.address, add!)}>Add liquidity</Button>
        </div>
        <div className="row end">
          <Field label="Remove (% of shares)"><Select value={share} onValue={setShare} options={['25', '50', '100']} /></Field>
          <Button disabled={!!busy || provider.shares === 0n} onClick={() => removeLiquidity(provider.address, Number(share))}>Remove liquidity</Button>
        </div>
        <div className="row end">
          <Field label="Trades"><Input value={count} onValue={setCount} inputMode="numeric" /></Field>
          <Field label="Seed"><Input value={seed} onValue={setSeed} inputMode="numeric" /></Field>
          <Button disabled={!!busy || !Number.isInteger(n) || n < 1 || n > 200} onClick={() => randomTrades(n, Number(seed) || 0)}>Random trades</Button>
        </div>
      </Section>
      <Section title="Pool price after each action">
        <LineChart height={190} x={(v) => String(Math.round(v))} xLabel="Action" series={[{ name: 'USD per WETH', slot: 0, points: history.map((p, i): [number, number] => [i, p.spot]), step: true }]} />
      </Section>
      <Section title={`${name(shown.address)}: liquidity position against holding`}>
        <LineChart height={190} x={(v) => String(Math.round(v))} xLabel="Action" y={(v) => `${v.toFixed(Math.abs(v) < 0.1 ? 3 : 2)}%`} series={[
          { name: 'Actual, with fees', slot: 0, points: points.map((p): [number, number] => [p.i, p.hold ? (p.lp / p.hold - 1) * 100 : 0]) },
          { name: 'Price move alone', slot: 1, points: points.map((p): [number, number] => [p.i, p.divergence * 100]) },
        ]} />
        {latest && latest.hold > 0 && (
          <p className="muted" data-testid="lp-summary">
            Position {wad(e6(latest.lp))} USD, holding {wad(e6(latest.hold))} USD: {percent(latest.lp / latest.hold - 1)}. Below zero is impermanent loss that fees have not made up.
          </p>
        )}
      </Section>
    </div>
  )
}

function SandwichSim({ victim, zeroForOne, balance, attackerBalance }: { victim: Hex; zeroForOne: boolean; balance: bigint; attackerBalance: bigint }) {
  const busy = useDefi((s) => s.busy)
  const [size, setSize] = useState(5)
  const [attack, setAttack] = useState(5)
  const [slip, setSlip] = useState(3)
  const [result, setResult] = useState<Sandwich>()
  const [error, setError] = useState<string | null>(null)
  // Sliders are in WETH-sized units; USD trades are 2,000 times larger.
  const unit = zeroForOne ? 1 : 2000
  const [sym, outSym] = zeroForOne ? SYM : [SYM[1], SYM[0]]
  const clamp = (v: number, max: bigint) => Math.min(v, Math.floor(num(max) / unit))
  const victimSize = clamp(size, balance), attackSize = clamp(attack, attackerBalance)

  const run = async () => {
    setError(null)
    setResult(undefined)
    try {
      setResult(await sandwich(victim, zeroForOne, e18(victimSize * unit), e18(attackSize * unit), slip))
    } catch (e) {
      setError(errText(e))
    }
  }
  const lost = result?.got === undefined ? 0n : result.alone - result.got
  return (
    <div className="defi-divided">
      <Section title="Sandwich simulator">
        <p className="muted">An attacker buys in front of {name(victim)}’s swap ({sym} to {outSym}, as selected above) and sells right after. Both runs use real transactions and are then rolled back.</p>
        <div className="defi-form">
          <Field label={`Victim swaps ${wad(e18(victimSize * unit), 0)} ${sym}`}><Slider aria-label="Victim amount" min={1} max={40} value={size} onValue={setSize} /></Field>
          <Field label={`Attacker uses ${wad(e18(attackSize * unit), 0)} ${sym}`}><Slider aria-label="Attacker size" min={1} max={80} value={attack} onValue={setAttack} /></Field>
          <Field label={`Victim slippage tolerance ${slip}%`}><Slider aria-label="Victim slippage tolerance" min={0} max={30} step={0.5} value={slip} onValue={setSlip} /></Field>
        </div>
        <div className="row"><Button disabled={!!busy || victimSize <= 0 || attackSize <= 0} onClick={run}>Run sandwich</Button></div>
        {error && <ErrorBox error={error} />}
        {result && (
          <div className="stack" data-testid="sandwich-result">
            <div className="row">
              {result.got === undefined
                ? <><Badge tone="good">Victim protected</Badge><span>Slippage protection reverted the swap. The attacker is left with the round trip’s fees.</span></>
                : <><Badge tone={lost > 0n ? 'critical' : 'good'}>Victim sandwiched</Badge><span>The swap went through at a worse price, within the {slip}% tolerance.</span></>}
            </div>
            <Stats>
              <Stat label="Attacker profit" value={`${wad(result.profit, 4)} ${SYM[result.zeroForOne ? 0 : 1]}`} sub={name(result.attacker)} />
              <Stat label="Victim loss" value={result.got === undefined ? 'None' : `${wad(lost, 4)} ${SYM[result.zeroForOne ? 1 : 0]}`} sub={result.got === undefined ? 'Swap did not happen' : percent(-Number((lost * 1_000_000n) / result.alone) / 1e6)} />
              <Stat label="Victim alone gets" value={`${wad(result.alone, 4)} ${SYM[result.zeroForOne ? 1 : 0]}`} sub={`minimum ${wad(result.minOut, 4)}`} />
              <Stat label="Victim sandwiched gets" value={result.got === undefined ? 'Reverted' : `${wad(result.got, 4)} ${SYM[result.zeroForOne ? 1 : 0]}`} sub={result.got === undefined ? 'below the minimum' : 'behind the attacker'} />
            </Stats>
            {result.reason && <p className="muted">{result.reason}</p>}
          </div>
        )}
      </Section>
    </div>
  )
}
