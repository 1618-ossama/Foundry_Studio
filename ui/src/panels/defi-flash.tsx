import { useState } from 'react'
import type { Hex } from 'viem'
import { LineChart } from '../components/charts'
import { Badge, Button, Field, Input, KV, Section, Stat, Stats } from '../components/ui'
import { decodeRevert } from '../lib/abi'
import { callTree, deploy, read, write, type Deployed } from '../lib/chain'
import { int, wad } from '../lib/format'
import { labContract, LAB, openTx } from '../store'
import { arbProfit, bestArb, flashFee, type Reserves } from './defi-curves'
import { parseAmountOr } from './defi-input'
import { e18, friendly, log, num, tx, useDefi } from './defi-lab'
import { FEE_BPS, spot, WAD } from './defi-model'
import { defineModule } from './defi-module'
import { attempt, Changes, ModelShell } from './defi-parts'

interface Contracts { main: Deployed; lender: Deployed; poolB: Deployed }
interface Data { a: Reserves; b: Reserves; lender: bigint; owner: bigint }

const flash = defineModule<Contracts, Data, { a: number; b: number }, number>({
  name: 'flash loan model',
  async deploy(lab, priceB) {
    const [alice, bob] = lab.actors
    const lender = await deploy(labContract('FlashLender'), [lab.usd.address, 9n], alice, { label: 'Flash lender' })
    const poolB = await deploy(labContract('Amm'), [lab.weth.address, lab.usd.address, FEE_BPS], alice, { label: 'Pool B' })
    const main = await deploy(labContract('Arbitrageur'), [lender.address], bob, { label: 'Arbitrageur' })
    for (const [d, label, from] of [[lender, 'Deploy flash lender', alice], [poolB, 'Deploy pool B', alice], [main, 'Deploy arbitrageur', bob]] as const) log(label, d.receipt, from)
    await tx('Fund the flash lender', lab.usd, 'mint', [lender.address, e18(1_000_000)], alice)
    await tx('Mint WETH for pool B', lab.weth, 'mint', [alice, e18(50)], alice)
    const usdB = e18(50 * priceB)
    await tx('Mint USD for pool B', lab.usd, 'mint', [alice, usdB], alice)
    await tx('Approve WETH for pool B', lab.weth, 'approve', [poolB.address, e18(50)], alice)
    await tx('Approve USD for pool B', lab.usd, 'approve', [poolB.address, usdB], alice)
    await tx('Seed pool B', poolB, 'addLiquidity', [e18(50), usdB], alice)
    return { main, lender, poolB }
  },
  read: (c, lab) => flashData(c, lab.amm, lab.usd, lab.actors[1]),
  point: (d) => ({ a: num(spot(d.a.weth, d.a.usd)), b: num(spot(d.b.weth, d.b.usd)) }),
})

interface Report { hash: Hex; reason: string | null; gas: number; before: Data; after: Data; expected: bigint }

async function runArbitrage(amount: bigint, minProfit: bigint): Promise<Report> {
  return flash.run('Sending the flash loan', async (c, lab) => {
    const bob = lab.actors[1]
    const before = await flashData(c, lab.amm, lab.usd, bob)
    const aCheaper = spot(before.a.weth, before.a.usd) <= spot(before.b.weth, before.b.usd)
    const [buy, sell] = aCheaper ? [lab.amm, c.poolB] : [c.poolB, lab.amm]
    const expected = arbProfit(amount, aCheaper ? before.a : before.b, aCheaper ? before.b : before.a)
    // Mined even when it is going to fail, so the failed transaction can be opened and inspected.
    const receipt = await write(c.main, 'run', [buy.address, sell.address, amount, minProfit], bob, { force: true })
    let reason: string | null = null
    if (receipt.status === '0x0') {
      const output = (await callTree(receipt.transactionHash)).output
      reason = friendly(new Error(`Reverted: ${decodeRevert(output, LAB) ?? 'no reason given'}`)).message
    }
    log(`Flash loan of ${wad(amount)} USD${reason ? ' (reverted)' : ''}`, receipt, bob)
    return { hash: receipt.transactionHash, reason, gas: Number(receipt.gasUsed), before, after: await flashData(c, lab.amm, lab.usd, bob), expected }
  })
}

async function flashData(c: Contracts, amm: Deployed, usd: Deployed, bob: Hex): Promise<Data> {
  const n = (d: Deployed, fn: string, args: unknown[] = []) => read<bigint>(d, fn, args)
  const [aw, au, bw, bu, lender, owner] = await Promise.all([
    n(amm, 'reserve0'), n(amm, 'reserve1'), n(c.poolB, 'reserve0'), n(c.poolB, 'reserve1'), n(usd, 'balanceOf', [c.lender.address]), n(usd, 'balanceOf', [bob]),
  ])
  return { a: { weth: aw, usd: au }, b: { weth: bw, usd: bu }, lender, owner }
}

export function FlashTab() {
  const { c, data, failed } = flash.use()
  const busy = useDefi((s) => s.busy)
  const [priceB, setPriceB] = useState('2200')
  const [amount, setAmount] = useState('4000')
  const [minProfit, setMinProfit] = useState('0')
  const [report, setReport] = useState<Report>()
  const [error, setError] = useState<string | null>(null)
  const act = attempt(setError)
  const p = Number(priceB)
  const validPrice = Number.isInteger(p) && p >= 100 && p <= 100_000
  const size = parseAmountOr(amount)
  const floor = minProfit.trim() === '0' ? 0n : parseAmountOr(minProfit)

  let body = null
  if (data) {
    const priceA = spot(data.a.weth, data.a.usd), other = spot(data.b.weth, data.b.usd)
    const [buy, sell] = priceA <= other ? [data.a, data.b] : [data.b, data.a]
    const best = bestArb(buy, sell)
    const predicted = size ? arbProfit(size, buy, sell) : undefined
    const chosen = size ? num(size) : 0
    const top = Math.max(1000, best * 2.2, Math.min(chosen * 1.2, 400_000))
    const profitAt = (x: number) => num(arbProfit(BigInt(Math.round(x)) * WAD, buy, sell))
    const points = Array.from({ length: 61 }, (_, i): [number, number] => [(top * i) / 60, profitAt((top * i) / 60)])
    body = (
      <>
        <Stats>
          <Stat label="Pool A price" value={`${wad(priceA)} USD`} />
          <Stat label="Pool B price" value={`${wad(other)} USD`} />
          <Stat label="Lender holds" value={`${wad(data.lender)} USD`} />
          <Stat label="Bob holds" value={`${wad(data.owner)} USD`} />
        </Stats>
        <div className="cols">
          <Section title="Borrow, trade, repay">
            <p className="muted">Bob’s contract borrows USD, buys WETH in {priceA <= other ? 'pool A' : 'pool B'} and sells it in {priceA <= other ? 'pool B' : 'pool A'}. It needs no money of its own: if it cannot repay, none of it happens.</p>
            <div className="defi-form">
              <Field label="Borrow (USD)" error={amount && !size ? 'Enter a positive number' : undefined}><Input value={amount} onValue={setAmount} inputMode="decimal" /></Field>
              <Field label="Minimum profit (USD)" error={floor === undefined ? 'Zero or more' : undefined}><Input value={minProfit} onValue={setMinProfit} inputMode="decimal" /></Field>
            </div>
            <KV rows={[
              ['Flash fee (0.09%)', size ? `${wad(flashFee(size), 4)} USD` : '—'],
              ['Predicted profit', predicted === undefined ? '—' : <strong data-testid="flash-predicted">{wad(predicted, 4)} USD</strong>],
              ['Best size', best ? `${int(Math.round(best))} USD` : 'None: the price gap does not cover the fees'],
            ]} />
            <div className="row">
              <Button kind="primary" icon="play" disabled={!!busy || !size || floor === undefined} onClick={() => act(async () => { setReport(undefined); setReport(await runArbitrage(size!, floor!)) })}>Run flash loan</Button>
              <Button disabled={!best} onClick={() => setAmount(String(Math.round(best)))}>Use best size</Button>
              <Button disabled={!!busy} onClick={() => setAmount('100000')}>Try far too much</Button>
            </div>
          </Section>
          <Section title="Profit against the size of the loan">
            <LineChart height={220} xLabel="USD borrowed" series={[{ name: 'Profit after repaying (USD)', slot: 0, points }]} refLine={{ y: 0, label: 'Break even' }} yLabel="Profit after repaying, USD" yMax={best ? profitAt(best) * 1.3 : undefined}
              markers={[...(best ? [{ x: best, y: profitAt(best), label: 'best', slot: 1 }] : []), ...(chosen > 0 && chosen <= top ? [{ x: chosen, y: profitAt(chosen), label: Math.abs(chosen - best) > top * 0.12 ? 'yours' : ' ', slot: 2 }] : [])]} />
          </Section>
        </div>
        {report && (
          <div className="stack defi-divided" data-testid="flash-result">
            <div className="row">
              {report.reason
                ? <><Badge tone="critical">Reverted as a whole</Badge><span>{report.reason}</span></>
                : <><Badge tone="good">Repaid</Badge><span>Profit {wad(report.after.owner - report.before.owner, 4)} USD, {report.after.owner - report.before.owner === report.expected ? 'exactly as predicted' : `predicted ${wad(report.expected, 4)}`}.</span></>}
              <Button small kind="ghost" onClick={() => openTx(report.hash)}>Open transaction</Button>
            </div>
            <Changes rows={[
              ['Pool A price (USD)', wad(spot(report.before.a.weth, report.before.a.usd)), wad(spot(report.after.a.weth, report.after.a.usd))],
              ['Pool B price (USD)', wad(spot(report.before.b.weth, report.before.b.usd)), wad(spot(report.after.b.weth, report.after.b.usd))],
              ['Lender USD', wad(report.before.lender, 4), wad(report.after.lender, 4)],
              ['Bob USD', wad(report.before.owner, 4), wad(report.after.owner, 4)],
            ]} />
            <p className="muted">Gas used: {int(report.gas)}. Gas is paid even when the transaction reverts.</p>
          </div>
        )}
      </>
    )
  }

  return (
    <ModelShell
      intro="A flash loan lends any amount with no collateral, on the condition that it comes back before the transaction ends. Here it pays for an arbitrage between the lab’s pool (A) and a second pool (B) priced differently."
      simplified="one token to borrow, two constant-product pools, the trade size chosen off chain, and nobody competing for the same opportunity."
      deployed={!!c && !!data} failed={failed} error={error} invalid={!validPrice}
      onDeploy={() => act(async () => { setReport(undefined); await flash.deploy(p) })}
      params={<Field label="Pool B price (USD per WETH)" error={validPrice ? undefined : 'A whole number from 100 to 100,000'}><Input value={priceB} onValue={setPriceB} inputMode="numeric" /></Field>}>
      {body}
    </ModelShell>
  )
}
