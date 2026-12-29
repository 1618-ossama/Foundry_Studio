import { useState } from 'react'
import { maxUint256 } from 'viem'
import { LineChart, Meter } from '../components/charts'
import { Badge, Button, ErrorBox, Field, Input, KV, Section, Select, Slider } from '../components/ui'
import { errText, wad } from '../lib/format'
import { e18, lend, liquidate, name, num, priceCrash, setPrice, skipDays, useDefi, type Actor, type CrashReport, type LendingAction } from './defi-lab'
import { healthFactor, isDust, liquidation, liquidationPrice, loanToValue, WAD } from './defi-model'
import { parseAmountOr, percent } from './defi-input'

function Health({ actor: { hf, collateral }, who }: { actor: Actor; who: string }) {
  if (hf === undefined) return <span className="muted">No debt</span>
  if (isDust(collateral)) return <Badge tone="critical">Bad debt</Badge>
  const v = num(hf)
  const tone = hf < WAD ? 'critical' : v < 1.2 ? 'warning' : 'good'
  return (
    <div className="defi-health">
      <Badge tone={tone}>{v > 100 ? '>100' : v.toFixed(3)} {hf < WAD ? 'liquidatable' : v < 1.2 ? 'at risk' : 'safe'}</Badge>
      {/* The bar is full at a health factor of 2. */}
      <Meter value={v / 2} tone={tone} label={`Health factor of ${who}`} />
    </div>
  )
}

export function LendingTab() {
  const { lab, data, busy } = useDefi()
  const [selected, setSelected] = useState(1)
  const [amounts, setAmounts] = useState({ deposit: '10', borrow: '10000', repay: '1000', withdraw: '1' })
  const [error, setError] = useState<string | null>(null)
  const [dragged, setDragged] = useState<number | null>(null)
  const [liquidator, setLiquidator] = useState(4)
  const [step, setStep] = useState('10')
  const [crash, setCrash] = useState<CrashReport>()
  const [seizure, setSeizure] = useState<{ who: string; repaid: bigint; seized: bigint; bonus: bigint }>()
  if (!lab || !data) return null

  const actor = data.actors[selected]
  const who = name(actor.address)
  const act = async (f: () => Promise<unknown>) => {
    setError(null)
    try {
      await f()
    } catch (e) {
      setError(errText(e))
    }
  }
  const price = dragged ?? Math.round(num(data.price))
  const commit = () => {
    if (dragged === null) return
    if (e18(dragged) !== data.price) void act(() => setPrice(e18(dragged))).finally(() => setDragged(null))
    else setDragged(null)
  }
  const payer = data.actors[liquidator === selected ? (selected === 4 ? 3 : 4) : liquidator]
  const plan = liquidation(actor.collateral, actor.debt, data.price)
  const unhealthy = actor.hf !== undefined && actor.hf < WAD

  return (
    <div className="pad">
      <div className="defi-scroll">
        <table className="table defi-positions">
          <thead><tr><th>Account</th><th className="num">Collateral (WETH)</th><th className="num">Debt (USD)</th><th>Health factor</th><th className="num">LTV</th></tr></thead>
          <tbody>
            {data.actors.map((a: Actor, i) => (
              <tr key={a.address} className={`clickable${i === selected ? ' on' : ''}`} onClick={() => setSelected(i)}>
                <td><button type="button" className="defi-pick" aria-pressed={i === selected} onClick={() => setSelected(i)}>{name(a.address)}</button></td>
                <td className="num">{wad(a.collateral, 3)}</td>
                <td className="num">{wad(a.debt, 2)}</td>
                <td><Health actor={a} who={name(a.address)} /></td>
                <td className="num">{a.debt && !isDust(a.collateral) ? percent(loanToValue(a.collateral, a.debt, data.price)) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && <ErrorBox error={error} />}
      <div className="cols defi-divided">
        <Section title={`${who}’s position`}>
          <p className="muted">Wallet: {wad(actor.weth, 3)} WETH, {wad(actor.usd)} USD. Borrow limit 75% of collateral value; liquidation at 80%.</p>
          {(['deposit', 'borrow', 'repay', 'withdraw'] as LendingAction[]).map((action) => {
            const unit = action === 'deposit' || action === 'withdraw' ? 'WETH' : 'USD'
            const label = action[0].toUpperCase() + action.slice(1)
            const v = parseAmountOr(amounts[action])
            return (
              <div className="row end" key={action}>
                <Field label={`${label} (${unit})`}><Input value={amounts[action]} inputMode="decimal" onValue={(t) => setAmounts({ ...amounts, [action]: t })} /></Field>
                <Button className="defi-act" disabled={!!busy || !v} onClick={() => act(() => lend(actor.address, action, v!))}>{label}</Button>
                {action === 'repay' && <Button disabled={!!busy || !actor.debt} onClick={() => act(() => lend(actor.address, 'repay', maxUint256))}>Repay all</Button>}
              </div>
            )
          })}
        </Section>
        <Section title="Price oracle and time">
          <Field label={`Oracle price: ${price.toLocaleString('en-US')} USD per WETH`} hint="Sends setPrice when you release. Independent of the pool price.">
            <Slider aria-label="Oracle price" min={200} max={4000} step={10} value={price} onValue={setDragged} onCommit={commit} />
          </Field>
          <div className="row">
            <Button disabled={!!busy} onClick={() => act(() => setPrice(e18(2000)))}>Reset to 2,000</Button>
            <Button icon="clock" disabled={!!busy} title="Advance chain time so interest accrues" onClick={() => act(() => skipDays(30))}>Skip 30 days</Button>
          </div>
          <HealthChart actor={actor} who={who} price={data.price} preview={dragged === null ? undefined : e18(dragged)} />
        </Section>
        <Section title="Liquidation">
          {actor.debt === 0n ? (
            <p className="muted">{who} has no debt. Select a borrower in the table.</p>
          ) : (
            <>
              <KV rows={[
                ['Repay', `${wad(plan.repay)} USD`],
                ['Seize', `${wad(plan.seized, 4)} WETH`],
                ['Bonus (5%)', `${wad(plan.bonus)} USD`],
                ...(plan.shortfall ? [['Bad debt left', `${wad(plan.shortfall)} USD`] as [string, string]] : []),
              ]} />
              <div className="row end">
                <Field label="Liquidator"><Select value={String(data.actors.indexOf(payer))} onValue={(v) => setLiquidator(Number(v))} options={data.actors.flatMap((a, i) => (i === selected ? [] : [{ value: String(i), label: name(a.address) }]))} /></Field>
                <Button disabled={!!busy} onClick={() => act(async () => { setSeizure(undefined); setSeizure({ who, ...(await liquidate(payer.address, actor.address)) }) })}>Liquidate {who}</Button>
              </div>
              {!unhealthy && <p className="muted">The figures apply once the health factor is below 1; until then the contract refuses.</p>}
            </>
          )}
          {seizure && <p data-testid="liquidation-result">Liquidated {seizure.who}: repaid {wad(seizure.repaid)} USD, seized {wad(seizure.seized, 4)} WETH, bonus {wad(seizure.bonus)} USD.</p>}
        </Section>
        <Section title="Price crash scenario">
          <p className="muted">Steps the oracle down to 45% of today’s price, liquidating as positions turn unhealthy. Opens three example positions if nobody has borrowed. Big steps gap past the liquidation bonus and leave bad debt.</p>
          <div className="row end">
            <Field label="Price step"><Select value={step} onValue={setStep} options={[{ value: '5', label: '5% per step' }, { value: '10', label: '10% per step' }, { value: '30', label: '30% gaps' }]} /></Field>
            <Button disabled={!!busy} onClick={() => act(() => { setCrash(undefined); return priceCrash(Number(step), setCrash) })}>Run price crash</Button>
          </div>
          {crash && (
            <>
              <Badge tone={crash.badDebt ? 'critical' : 'good'}>{crash.badDebt ? `Bad debt ${wad(crash.badDebt)} USD` : 'No bad debt'}</Badge>
              <ol className="output defi-log" data-testid="crash-log">{crash.lines.map((l, i) => <li key={i}>{l}</li>)}</ol>
            </>
          )}
        </Section>
      </div>
    </div>
  )
}

function HealthChart({ actor, who, price, preview }: { actor: Actor; who: string; price: bigint; preview?: bigint }) {
  const liq = liquidationPrice(actor.collateral, actor.debt)
  if (liq === undefined || isDust(actor.collateral)) return <p className="muted">{actor.debt ? `${who} has debt and no collateral: that is bad debt.` : `Borrow as ${who} to see how the health factor moves with the price.`}</p>
  const now = preview ?? price
  const hf = (p: bigint) => num(healthFactor(actor.collateral, actor.debt, p)!)
  const lo = num(liq < now ? liq : now) * 0.5, hi = num(liq > now ? liq : now) * 1.8
  // Two labels on nearly the same point would be unreadable.
  const apart = Math.abs(num(liq) - num(now)) > (hi - lo) * 0.15
  const points = Array.from({ length: 41 }, (_, i): [number, number] => { const p = lo + ((hi - lo) * i) / 40; return [p, hf(BigInt(Math.round(p * 1e6)) * 10n ** 12n)] })
  return (
    <>
      <LineChart height={200} xLabel="Oracle price (USD)" y={(v) => v.toFixed(2)} refLine={{ y: 1, label: 'Liquidation' }} series={[{ name: `${who}’s health factor`, slot: 0, points }]}
        markers={[{ x: num(now), y: hf(now), label: !apart ? '' : preview === undefined ? 'now' : 'preview', slot: 2 }, { x: num(liq), y: 1, label: ' ', slot: 1 }]} />
      <p className="muted" data-testid="liq-price">Liquidatable below {wad(liq)} USD per WETH.</p>
    </>
  )
}
