import { useState } from 'react'
import { maxUint256 } from 'viem'
import { LineChart } from '../components/charts'
import { Badge, Button, Field, Input, KV, Section, Select, Stat, Stats } from '../components/ui'
import { deploy, read, write, type Deployed } from '../lib/chain'
import { wad } from '../lib/format'
import { labContract } from '../store'
import { inflationAttack, shareUnit, toShares } from './defi-curves'
import { parseAmountOr } from './defi-input'
import { log, name, num, tx, useDefi } from './defi-lab'
import { WAD } from './defi-model'
import { defineModule } from './defi-module'
import { attempt, ModelShell } from './defi-parts'

/** null: the naive vault; a number: virtual shares 10^offset. */
type Offset = number | null
interface Contracts { main: Deployed; offset: Offset }
interface Holder { address: `0x${string}`; shares: bigint; value: bigint; usd: bigint }
interface Data { assets: bigint; supply: bigint; price: bigint; holders: Holder[] }

const VICTIM = 2, ATTACKER = 4

const vault = defineModule<Contracts, Data, number, Offset>({
  name: 'vault model',
  async deploy(lab, offset) {
    const [alice] = lab.actors
    const main = offset === null
      ? await deploy(labContract('YieldVault'), [lab.usd.address], alice, { label: 'Vault' })
      : await deploy(labContract('YieldVaultGuarded'), [lab.usd.address, offset], alice, { label: 'Vault' })
    log('Deploy vault', main.receipt, alice)
    for (const a of lab.actors) await tx(`${name(a)} approves USD for vault`, lab.usd, 'approve', [main.address, maxUint256], a)
    return { main, offset }
  },
  async read(c, lab) {
    const n = (d: Deployed, fn: string, args: unknown[] = []) => read<bigint>(d, fn, args)
    const [assets, supply, price, holders] = await Promise.all([
      n(c.main, 'totalAssets'), n(c.main, 'totalSupply'), n(c.main, 'sharePrice'),
      Promise.all(lab.actors.map(async (address): Promise<Holder> => {
        const shares = await n(c.main, 'balanceOf', [address])
        const [value, usd] = await Promise.all([n(c.main, 'convertToAssets', [shares]), n(lab.usd, 'balanceOf', [address])])
        return { address, shares, value: shares ? value : 0n, usd }
      })),
    ])
    return { assets, supply, price, holders }
  },
  point: (d) => num(d.price),
})

interface Step { label: string; assets: bigint; supply: bigint; attacker: bigint; victim: bigint }
interface Attack { offset: Offset; donation: bigint; deposit: bigint; steps: Step[]; profit: bigint; victim: bigint }

const attack = (offset: Offset, donation: bigint, deposit: bigint) =>
  vault.scenario('Running the inflation attack', offset, async ({ main }, lab, record): Promise<Attack> => {
    const [victim, attacker] = [lab.actors[VICTIM], lab.actors[ATTACKER]]
    const n = (d: Deployed, fn: string, args: unknown[] = []) => read<bigint>(d, fn, args)
    const start = await n(lab.usd, 'balanceOf', [attacker])
    const steps: Step[] = []
    const step = async (label: string, send: () => Promise<unknown>) => {
      await send()
      await record()
      const [assets, supply, a, v] = await Promise.all([n(main, 'totalAssets'), n(main, 'totalSupply'), n(main, 'balanceOf', [attacker]), n(main, 'balanceOf', [victim])])
      steps.push({ label, assets, supply, attacker: a, victim: v })
    }
    await step(`${name(attacker)} deposits 1 wei`, () => tx(`${name(attacker)} deposits 1 wei`, main, 'deposit', [1n, attacker], attacker))
    await step(`${name(attacker)} sends ${wad(donation)} USD to the vault`, () => tx(`${name(attacker)} donates to the vault`, lab.usd, 'transfer', [main.address, donation], attacker))
    await step(`${name(victim)} deposits ${wad(deposit)} USD`, () => tx(`${name(victim)} deposits ${wad(deposit)} USD`, main, 'deposit', [deposit, victim], victim))
    const shares = await n(main, 'balanceOf', [attacker])
    await step(`${name(attacker)} redeems every share`, async () => log(`${name(attacker)} redeems every share`, await write(main, 'redeem', [shares, attacker], attacker), attacker))
    const [end, left] = await Promise.all([n(lab.usd, 'balanceOf', [attacker]), n(main, 'balanceOf', [victim])])
    return { offset, donation, deposit, steps, profit: end - start, victim: await n(main, 'convertToAssets', [left]) }
  })

/** Share wei as whole shares; the naive attack is about single wei, so those are spelled out. */
const shares = (v: bigint, offset: Offset) => {
  const unit = shareUnit(offset)
  return v > 0n && v < unit / 1_000_000n ? `${v} wei` : wad((v * WAD) / unit, 4)
}

/** A donation can make one share worth more than all the money there is. */
const price = (v: number) => (v >= 1e9 ? v.toExponential(1) : v.toLocaleString('en-US', { maximumFractionDigits: 6 }))

export function VaultTab() {
  const { c, data, history, failed } = vault.use()
  const busy = useDefi((s) => s.busy)
  const [kind, setKind] = useState('naive')
  const [offsetText, setOffset] = useState('3')
  const [who, setWho] = useState(1)
  const [amount, setAmount] = useState('1000')
  const [part, setPart] = useState('100')
  const [gain, setGain] = useState('500')
  const [donation, setDonation] = useState('10000')
  const [victimIn, setVictimIn] = useState('10000')
  const [result, setResult] = useState<Attack>()
  const [error, setError] = useState<string | null>(null)
  const act = attempt(setError)
  const offset: Offset = kind === 'naive' ? null : Number(offsetText)
  const input = parseAmountOr(amount), yielded = parseAmountOr(gain), d = parseAmountOr(donation), v = parseAmountOr(victimIn)

  const fixedOffset = offset ?? 3
  const spread = d && v ? Array.from({ length: 81 }, (_, i) => (i * 2 * num(v)) / 80) : []
  const profits = (o: Offset) => spread.map((x): [number, number] => [x, num(inflationAttack(BigInt(Math.round(x)) * WAD, v!, o).profit)])

  const holder = data?.holders[who]
  const body = data && c && holder && (
    <>
      <Stats>
        <Stat label="Vault" value={c.offset === null ? 'Naive' : `Virtual shares, offset ${c.offset}`} />
        <Stat label="Assets" value={`${wad(data.assets)} USD`} />
        <Stat label="Shares" value={shares(data.supply, c.offset)} />
        <Stat label="Share price" value={`${price(num(data.price))} USD`} sub={data.price > 1_000_000n * WAD ? 'Inflated by a donation: a share is far more than anyone holds' : undefined} />
      </Stats>
      <div className="cols">
        <Section title="Deposit, earn, redeem">
          <div className="row end">
            <Field label="Account"><Select value={String(who)} onValue={(x) => setWho(Number(x))} options={data.holders.map((h, i) => ({ value: String(i), label: name(h.address) }))} /></Field>
            <Field label="Deposit (USD)" hint={input ? `for ${shares(toShares(input, data.supply, data.assets, c.offset), c.offset)} shares` : undefined}><Input value={amount} onValue={setAmount} inputMode="decimal" /></Field>
            <Button disabled={!!busy || !input} onClick={() => act(() => vault.run('Depositing', (m) => tx(`${name(holder.address)} deposits ${wad(input!)} USD`, m.main, 'deposit', [input, holder.address], holder.address)))}>Deposit</Button>
          </div>
          <div className="row end">
            <Field label="Redeem (% of shares)"><Select value={part} onValue={setPart} options={['25', '50', '100']} /></Field>
            <Button disabled={!!busy || !holder.shares} onClick={() => act(() => vault.run('Redeeming', (m) => tx(`${name(holder.address)} redeems ${part}%`, m.main, 'redeem', [(holder.shares * BigInt(part)) / 100n, holder.address], holder.address)))}>Redeem</Button>
          </div>
          <div className="row end">
            <Field label="Yield (USD)"><Input value={gain} onValue={setGain} inputMode="decimal" /></Field>
            <Button disabled={!!busy || !yielded} onClick={() => act(() => vault.run('Adding yield', (m, lab) => tx(`The vault earns ${wad(yielded!)} USD`, lab.usd, 'mint', [m.main.address, yielded], lab.actors[0])))}>Add yield</Button>
          </div>
          <p className="muted">Yield is modelled as new USD arriving in the vault; a real vault earns it from a strategy. Shares do not change, so each one is worth more.</p>
          <KV rows={data.holders.filter((h) => h.shares).map((h) => [name(h.address), `${shares(h.shares, c.offset)} shares, worth ${wad(h.value, 4)} USD`])} />
        </Section>
        <Section title="Share price after each action">
          <LineChart height={200} y={price} x={(x) => String(Math.round(x))} xLabel="Action" series={[{ name: 'USD per share', slot: 0, step: true, points: history.map((h, i): [number, number] => [i, h.value]) }]} />
        </Section>
      </div>
    </>
  )

  return (
    <ModelShell
      intro="A vault takes a token and hands out shares of everything it holds, as in ERC-4626. Its share price is assets divided by shares, which the first depositor can inflate to steal the next deposit."
      simplified="no mint() or withdraw(), shares cannot be transferred, no fees, and yield is simply minted into the vault."
      deployed={!!c && !!data} failed={failed} error={error}
      onDeploy={() => act(async () => { setResult(undefined); await vault.deploy(offset) })}
      params={
        <>
          <Field label="Vault"><Select value={kind} onValue={setKind} options={[{ value: 'naive', label: 'Naive (vulnerable)' }, { value: 'guarded', label: 'With virtual shares (fixed)' }]} /></Field>
          {kind === 'guarded' && <Field label="Decimals offset"><Select value={offsetText} onValue={setOffset} options={['0', '1', '3', '6']} /></Field>}
        </>
      }>
      {body}
      <div className="cols defi-divided">
        <Section title="First-depositor inflation attack">
          <p className="muted">Deploys a fresh vault of the kind chosen above, then: Erin deposits 1 wei, sends the donation straight to the vault, Carol deposits, and Erin redeems.</p>
          <div className="defi-form">
            <Field label="Donation (USD)"><Input value={donation} onValue={setDonation} inputMode="decimal" /></Field>
            <Field label="Victim deposits (USD)"><Input value={victimIn} onValue={setVictimIn} inputMode="decimal" /></Field>
          </div>
          <div className="row"><Button disabled={!!busy || !d || !v} onClick={() => act(async () => { setResult(undefined); setResult(await attack(offset, d!, v!)) })}>Run attack</Button></div>
          {result && (
            <div className="stack" data-testid="attack-result">
              <div className="row">
                {result.profit > 0n
                  ? <><Badge tone="critical">Attack paid off</Badge><span>The attacker gains {wad(result.profit, 4)} USD.</span></>
                  : <><Badge tone="good">Attack failed</Badge><span>The attacker loses {wad(-result.profit, 4)} USD.</span></>}
              </div>
              <KV rows={[['Victim deposited', `${wad(result.deposit)} USD`], ['Victim can redeem', `${wad(result.victim, 4)} USD`], ['Vault', result.offset === null ? 'Naive' : `Virtual shares, offset ${result.offset}`]]} />
              <div className="defi-scroll">
                <table className="table defi-changes">
                  <thead><tr><th>Step</th><th className="num">Assets (USD)</th><th className="num">Shares</th><th className="num">Attacker</th><th className="num">Victim</th></tr></thead>
                  <tbody>
                    {result.steps.map((s) => (
                      <tr key={s.label}><td>{s.label}</td><td className="num">{wad(s.assets)}</td><td className="num">{shares(s.supply, result.offset)}</td><td className="num">{shares(s.attacker, result.offset)}</td><td className="num">{shares(s.victim, result.offset)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </Section>
        <Section title="Attacker’s profit against the donation">
          <LineChart height={220} xLabel="Donation (USD)" refLine={{ y: 0, label: 'Break even' }}
            series={spread.length ? [{ name: 'Naive vault', slot: 0, points: profits(null) }, { name: `Virtual shares, offset ${fixedOffset}`, slot: 1, points: profits(fixedOffset) }] : []} />
          <p className="muted">Computed with the vaults’ rounding, for the victim deposit above. The naive curve has teeth: each one is a whole number of shares the victim receives.</p>
        </Section>
      </div>
    </ModelShell>
  )
}
