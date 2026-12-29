// The deployed lab, its live state, and every transaction the DeFi panel sends. Module-level so it
// survives the panel being closed and reopened.
import { formatUnits, maxUint256, type Hex } from 'viem'
import { create } from 'zustand'
import { decodeLog } from '../lib/abi'
import { nameOf } from '../lib/names'
import { deploy, ensureNode, read, RevertError, rpc, sandbox, write, type Deployed } from '../lib/chain'
import { errText, wad } from '../lib/format'
import { get, labContract, useStore } from '../store'
import type { RpcReceipt } from '../types'
import { divergenceLoss, FEE_BPS, liquidation, rng, spot, valueAt, WAD, withSlippage } from './defi-model'

export const e18 = (n: number) => BigInt(n) * WAD
export const num = (v: bigint) => Number(formatUnits(v, 18))
export const SYM = ['WETH', 'USD'] as const

export interface Lab { weth: Deployed; usd: Deployed; amm: Deployed; oracle: Deployed; lending: Deployed; actors: Hex[]; code: string }
export interface Actor { address: Hex; weth: bigint; usd: bigint; shares: bigint; collateral: bigint; debt: bigint; hf: bigint | undefined }
export interface State {
  reserve0: bigint; reserve1: bigint; totalShares: bigint; price: bigint
  lendingWeth: bigint; lendingUsd: bigint; supply0: bigint; supply1: bigint
  actors: Actor[]
}
export interface Flow { from: Hex; to: Hex; token: 0 | 1; amount: bigint }
export interface Activity { hash: Hex; block: number; from: Hex; label: string; events: string[]; flows: Flow[] }
/** USD values at the pool price; `divergence` is what the price move alone would cost. */
export interface Position { lp: number; hold: number; divergence: number }
export interface Point { block: number; spot: number; providers: Record<string, Position> }

interface DefiState {
  lab: Lab | null
  /** A lab existed and the node no longer has it. */
  lost: boolean
  data: State | null
  activity: Activity[]
  history: Point[]
  /** What each liquidity provider would hold had they not provided. */
  hold: Record<string, [bigint, bigint]>
  busy: string | null
  error: string | null
}
const EMPTY = { data: null, activity: [], history: [], hold: {}, error: null }
export const useDefi = create<DefiState>(() => ({ lab: null, lost: false, busy: null, ...EMPTY }))
const set = useDefi.setState
const state = useDefi.getState

const forget = () => set({ lab: null, lost: true, ...EMPTY })
useStore.subscribe((s, p) => {
  if (state().lab && (!s.node.running || s.node.url !== p.node.url)) forget()
})

export const name = (a: string) => {
  const lab = state().lab
  if (lab) {
    if (a.toLowerCase() === lab.amm.address.toLowerCase()) return 'Pool'
    if (a.toLowerCase() === lab.lending.address.toLowerCase()) return 'Lending'
  }
  return nameOf(get().labels, a) ?? `${a.slice(0, 6)}…`
}

// ---- errors ----

export function friendly(e: unknown): Error {
  const m = errText(e)
  const slip = m.match(/Slippage\((\d+), (\d+)\)/)
  const unpaid = m.match(/NotRepaid\((\d+), (\d+)\)/)
  const unprofitable = m.match(/Unprofitable\((\d+), (\d+)\)/)
  const healthy = m.match(/Healthy\((\d+)\)/)
  const text = unpaid
    ? `The loan could not be repaid: ${wad(BigInt(unpaid[1]))} was owed and only ${wad(BigInt(unpaid[2]))} was left, so the whole transaction was undone. Borrow less.`
    : unprofitable
      ? `The profit of ${wad(BigInt(unprofitable[1]))} is below your minimum of ${wad(BigInt(unprofitable[2]))}, so the whole transaction was undone.`
      : m.includes('NoLiquidity')
        ? 'No liquidity there. Add a position around the current price, or swap the other way.'
        : m.includes('TooManyPositions')
          ? 'The pool holds at most 16 positions. Remove one first.'
          : slip
    ? `Slippage protection: the swap would return ${wad(BigInt(slip[1]), 4)}, below your minimum of ${wad(BigInt(slip[2]), 4)}. Raise the tolerance or trade less.`
    : healthy
      ? `This position is healthy (health factor ${BigInt(healthy[1]) > e18(1000) ? 'unlimited' : wad(BigInt(healthy[1]), 3)}). It can only be liquidated below 1.`
      : m.includes('ExceedsLtv')
        ? 'That would push the debt above 75% of the collateral value. Borrow or withdraw less, or deposit more first.'
        : m.includes('ZeroShares')
          ? 'Amounts too small to mint any pool shares.'
          : m.includes('arithmetic overflow')
            ? 'Not enough balance for that amount.'
            : m
  return text === m && e instanceof Error ? e : new Error(text)
}

/** Runs one user action at a time: others are disabled until it finishes. */
export async function exclusive<T>(label: string, f: () => Promise<T>): Promise<T> {
  if (state().busy) throw new Error('Another lab action is still running.')
  set({ busy: label })
  try {
    return await f()
  } catch (e) {
    throw friendly(e)
  } finally {
    // Read the chain first: once the buttons are enabled again, what they act on must be current.
    await refresh().catch(() => {})
    set({ busy: null })
  }
}

// ---- reading ----

let sequence = 0
/** True while a sandbox is open: the chain is showing state that is about to be thrown away. */
let sandboxed = false

async function readState(lab: Lab): Promise<State> {
  const { amm, oracle, lending, weth, usd } = lab
  const n = (d: Deployed, fn: string, args: unknown[] = []) => read<bigint>(d, fn, args)
  const [reserve0, reserve1, totalShares, price, lendingWeth, lendingUsd, supply0, supply1, actors] = await Promise.all([
    n(amm, 'reserve0'), n(amm, 'reserve1'), n(amm, 'totalShares'), n(oracle, 'price'),
    n(weth, 'balanceOf', [lending.address]), n(usd, 'balanceOf', [lending.address]), n(weth, 'totalSupply'), n(usd, 'totalSupply'),
    Promise.all(lab.actors.map(async (address): Promise<Actor> => {
      const [w, u, shares, collateral, debt, hf] = await Promise.all([
        n(weth, 'balanceOf', [address]), n(usd, 'balanceOf', [address]), n(amm, 'sharesOf', [address]),
        n(lending, 'collateralOf', [address]), n(lending, 'debtOf', [address]), n(lending, 'healthFactor', [address]),
      ])
      return { address, weth: w, usd: u, shares, collateral, debt, hf: hf === maxUint256 ? undefined : hf }
    })),
  ])
  return { reserve0, reserve1, totalShares, price, lendingWeth, lendingUsd, supply0, supply1, actors }
}

let latest: Promise<void> = Promise.resolve()
/**
 * Resolves once the figures on screen are current. A new block starts another reading, which replaces this
 * one, so that one has to be waited for as well.
 */
export async function refresh() {
  latest = reload()
  for (let p; p !== latest; ) await (p = latest)
}
async function reload() {
  const lab = state().lab
  if (!lab || sandboxed) return
  const mine = ++sequence
  const [code, block] = await Promise.all([rpc<Hex>('eth_getCode', lab.amm.address, 'latest'), rpc<Hex>('eth_blockNumber')])
  if (mine !== sequence || sandboxed || state().lab !== lab) return
  if (code !== lab.code) return forget()
  const data = await readState(lab)
  if (mine !== sequence || sandboxed || state().lab !== lab) return
  // A snapshot revert removes blocks, and with them what happened in them.
  const kept = <T extends { block: number }>(a: T[]) => a.filter((x) => x.block <= Number(block))
  set((s) => ({ data, activity: kept(s.activity), history: kept(s.history) }))
}

/** Appends the pool price and each provider's position to the history. */
async function record() {
  const { lab, hold } = state()
  if (!lab) return
  const [d, block] = await Promise.all([readState(lab), rpc<Hex>('eth_blockNumber')])
  const price = spot(d.reserve0, d.reserve1)
  const providers: Point['providers'] = {}
  for (const a of d.actors) {
    const h = hold[a.address]
    if (!h || d.totalShares === 0n) continue
    providers[a.address] = {
      lp: num(valueAt((a.shares * d.reserve0) / d.totalShares, (a.shares * d.reserve1) / d.totalShares, price)),
      hold: num(valueAt(h[0], h[1], price)),
      divergence: h[0] > 0n ? divergenceLoss(num(price) / num(spot(h[0], h[1]))) : 0,
    }
  }
  set((s) => ({ data: d, history: [...s.history, { block: Number(block), spot: num(price), providers }] }))
}

// ---- sending ----

const CONTRACTS = () => ['Token', 'Amm', 'Lending', 'Oracle', 'FlashLender', 'Arbitrageur', 'YieldVault', 'RangePool', 'StableSwap'].map(labContract)

function describe(receipt: RpcReceipt, lab: Lab) {
  const tokens = [lab.weth.address.toLowerCase(), lab.usd.address.toLowerCase()]
  const events: string[] = []
  const flows: Flow[] = []
  for (const log of receipt.logs) {
    const d = decodeLog(log, CONTRACTS())
    if (!d) continue
    const at = tokens.indexOf(log.address.toLowerCase())
    const token = at === 0 ? 0 : at === 1 ? 1 : undefined
    const arg = (v: { type: string; value: string; name: string }) => {
      if (v.name === 'id') return v.value
      if (v.type === 'address') return name(v.value)
      if (v.type === 'uint256') return BigInt(v.value) === maxUint256 ? 'unlimited' : wad(BigInt(v.value), 4)
      return v.value
    }
    const where = token === undefined ? name(log.address) : SYM[token]
    const [sym0, sym1] = where.startsWith('Stable') ? ['DAI', 'USDC'] : SYM
    events.push(`${where} ${d.name}(${d.args.map((a) => (a.name === 'zeroForOne' ? (a.value === 'true' ? `${sym0} to ${sym1}` : `${sym1} to ${sym0}`) : `${a.name} ${arg(a)}`)).join(', ')})`)
    if (token !== undefined && d.name === 'Transfer') flows.push({ from: d.args[0].value as Hex, to: d.args[1].value as Hex, token, amount: BigInt(d.args[2].value) })
  }
  return { events, flows }
}

export function log(label: string, receipt: RpcReceipt, from: Hex) {
  const lab = state().lab
  if (!lab) return
  const entry = { hash: receipt.transactionHash, block: Number(receipt.blockNumber), from, label, ...describe(receipt, lab) }
  set((s) => ({ activity: [...s.activity.slice(-299), entry] }))
}

export async function tx(label: string, d: Deployed, fn: string, args: unknown[], from: Hex): Promise<RpcReceipt> {
  const receipt = await write(d, fn, args, from)
  log(label, receipt, from)
  return receipt
}

// ---- setup ----

export const setUp = () =>
  exclusive('Setting up the lab', async () => {
    await ensureNode()
    if ((await rpc<boolean>('anvil_getAutomine').catch(() => true)) === false)
      throw new Error('The node is not mining on every transaction. Switch Mining to "Automine" in the Node panel, then set up the lab.')
    const actors = get().accounts.slice(0, 5)
    if (actors.length < 5) throw new Error('The lab needs five unlocked accounts. Start Anvil with at least 5.')
    set({ lab: null, lost: false, ...EMPTY })
    const [alice] = actors
    const weth = await deploy(labContract('Token'), ['Wrapped Ether', 'WETH'], alice, { label: 'WETH' })
    const usd = await deploy(labContract('Token'), ['US Dollar', 'USD'], alice, { label: 'USD' })
    const amm = await deploy(labContract('Amm'), [weth.address, usd.address, FEE_BPS], alice, { label: 'Pool' })
    const oracle = await deploy(labContract('Oracle'), [e18(2000)], alice)
    const lending = await deploy(labContract('Lending'), [weth.address, usd.address, oracle.address, WAD / 20n], alice)
    const code = await rpc<Hex>('eth_getCode', amm.address, 'latest')
    set({ lab: { weth, usd, amm, oracle, lending, actors, code }, hold: { [alice]: [e18(100), e18(200_000)] } })
    for (const [d, label] of [[weth, 'Deploy WETH'], [usd, 'Deploy USD'], [amm, 'Deploy pool'], [oracle, 'Deploy oracle'], [lending, 'Deploy lending']] as const) log(label, d.receipt, alice)
    for (const a of actors) {
      const who = name(a)
      // The first account also gets what it seeds the pool with.
      const seed = a === alice ? 2n : 1n
      await tx(`Mint WETH to ${who}`, weth, 'mint', [a, e18(100) * seed], alice)
      await tx(`Mint USD to ${who}`, usd, 'mint', [a, e18(200_000) * seed], alice)
      for (const [token, sym] of [[weth, 'WETH'], [usd, 'USD']] as const) {
        await tx(`${who} approves ${sym} for pool`, token, 'approve', [amm.address, maxUint256], a)
        await tx(`${who} approves ${sym} for lending`, token, 'approve', [lending.address, maxUint256], a)
      }
    }
    await tx('Seed pool liquidity', amm, 'addLiquidity', [e18(100), e18(200_000)], alice)
    await tx('Fund lending pool', usd, 'mint', [lending.address, e18(500_000)], alice)
    await record()
  })

export const need = () => {
  const lab = state().lab
  if (!lab) throw new Error('Set up the lab first.')
  return lab
}

// ---- AMM ----

export const quoteOnChain = (zeroForOne: boolean, amountIn: bigint) => read<bigint>(need().amm, 'quote', [zeroForOne, amountIn])

async function doSwap(trader: Hex, zeroForOne: boolean, amountIn: bigint, minOut: bigint) {
  const lab = need()
  const receipt = await write(lab.amm, 'swap', [zeroForOne, amountIn, minOut], trader)
  const out = describe(receipt, lab).flows.find((f) => f.to.toLowerCase() === trader.toLowerCase())?.amount ?? 0n
  return { receipt, out }
}

export const swap = (trader: Hex, zeroForOne: boolean, amountIn: bigint, slippage: number) =>
  exclusive('Swapping', async () => {
    const quoted = await quoteOnChain(zeroForOne, amountIn)
    const { receipt, out } = await doSwap(trader, zeroForOne, amountIn, withSlippage(quoted, slippage))
    log(`${name(trader)} swaps ${wad(amountIn, 4)} ${SYM[zeroForOne ? 0 : 1]}`, receipt, trader)
    await record()
    return { quoted, out, zeroForOne }
  })

export const addLiquidity = (who: Hex, amount0: bigint) =>
  exclusive('Adding liquidity', async () => {
    const lab = need()
    const [r0, r1] = await Promise.all([read<bigint>(lab.amm, 'reserve0'), read<bigint>(lab.amm, 'reserve1')])
    const amount1 = r0 === 0n ? amount0 * 2000n : (amount0 * r1) / r0
    await tx(`${name(who)} adds liquidity`, lab.amm, 'addLiquidity', [amount0, amount1], who)
    set((s) => {
      const [h0, h1] = s.hold[who] ?? [0n, 0n]
      return { hold: { ...s.hold, [who]: [h0 + amount0, h1 + amount1] } }
    })
    await record()
  })

export const removeLiquidity = (who: Hex, percent: number) =>
  exclusive('Removing liquidity', async () => {
    const lab = need()
    const shares = await read<bigint>(lab.amm, 'sharesOf', [who])
    const part = (shares * BigInt(percent)) / 100n
    if (part === 0n) throw new Error(`${name(who)} has no pool shares to remove.`)
    await tx(`${name(who)} removes ${percent}% liquidity`, lab.amm, 'removeLiquidity', [part], who)
    set((s) => {
      const [h0, h1] = s.hold[who] ?? [0n, 0n]
      const keep = BigInt(100 - percent)
      return { hold: { ...s.hold, [who]: [(h0 * keep) / 100n, (h1 * keep) / 100n] } }
    })
    await record()
  })

export const randomTrades = (count: number, seed: number) =>
  exclusive('Trading', async () => {
    const lab = need()
    const random = rng(seed)
    let done = 0
    for (let i = 0; i < count; i++) {
      set({ busy: `Random trade ${i + 1} of ${count}` })
      const trader = lab.actors[Math.floor(random() * lab.actors.length)]
      const zeroForOne = random() < 0.5
      // 0.1 to 4 WETH, or the same worth in USD at the starting price.
      const amount = (BigInt(Math.round((0.1 + random() * 3.9) * 1000)) * WAD * (zeroForOne ? 1n : 2000n)) / 1000n
      if ((await read<bigint>(zeroForOne ? lab.weth : lab.usd, 'balanceOf', [trader])) < amount) continue
      const { receipt } = await doSwap(trader, zeroForOne, amount, 0n)
      log(`Random: ${name(trader)} swaps ${wad(amount, 3)} ${SYM[zeroForOne ? 0 : 1]}`, receipt, trader)
      await record()
      done++
    }
    return done
  })

export interface Sandwich {
  zeroForOne: boolean
  attacker: Hex
  minOut: bigint
  /** What the victim gets with nobody in front of them. */
  alone: bigint
  /** undefined: slippage protection reverted the victim's swap. */
  got: bigint | undefined
  reason?: string
  /** Attacker's change in the input token after buying and selling back. */
  profit: bigint
}

/** Front-run, victim, back-run as real transactions; then the victim alone. The chain is restored after each. */
export const sandwich = (victim: Hex, zeroForOne: boolean, amountIn: bigint, attackSize: bigint, slippage: number) =>
  exclusive('Simulating the sandwich', async (): Promise<Sandwich> => {
    const lab = need()
    const attacker = lab.actors[lab.actors[4] === victim ? 3 : 4]
    const token = zeroForOne ? lab.weth : lab.usd
    const minOut = withSlippage(await quoteOnChain(zeroForOne, amountIn), slippage)
    sandboxed = true
    try {
      const attacked = await sandbox(async () => {
        const before = await read<bigint>(token, 'balanceOf', [attacker])
        const front = await doSwap(attacker, zeroForOne, attackSize, 0n)
        let got: bigint | undefined
        let reason: string | undefined
        try {
          got = (await doSwap(victim, zeroForOne, amountIn, minOut)).out
        } catch (e) {
          if (!(e instanceof RevertError) || !e.message.includes('Slippage')) throw e
          reason = friendly(e).message
        }
        await doSwap(attacker, !zeroForOne, front.out, 0n)
        return { got, reason, profit: (await read<bigint>(token, 'balanceOf', [attacker])) - before }
      })
      const alone = await sandbox(async () => (await doSwap(victim, zeroForOne, amountIn, minOut)).out)
      return { zeroForOne, attacker, minOut, alone, ...attacked }
    } finally {
      sandboxed = false
    }
  })

// ---- lending ----

export type LendingAction = 'deposit' | 'borrow' | 'repay' | 'withdraw'
const VERB: Record<LendingAction, string> = { deposit: 'deposits', borrow: 'borrows', repay: 'repays', withdraw: 'withdraws' }

export const lend = (who: Hex, action: LendingAction, amount: bigint) =>
  exclusive('Sending', async () => {
    const unit = action === 'deposit' || action === 'withdraw' ? 'WETH' : 'USD'
    await tx(`${name(who)} ${VERB[action]} ${amount === maxUint256 ? 'all' : wad(amount, 4)} ${unit}`, need().lending, action, [amount], who)
  })

export const setPrice = (price: bigint) =>
  exclusive('Updating the oracle', async () => {
    const lab = need()
    await tx(`Oracle price set to ${wad(price)}`, lab.oracle, 'setPrice', [price], lab.actors[0])
  })

export const skipDays = (days: number) =>
  exclusive('Advancing time', async () => {
    await rpc('evm_increaseTime', days * 86_400)
    await rpc('evm_mine')
  })

/** Liquidates as much as the collateral covers. Returns what moved. */
async function doLiquidate(liquidator: Hex, user: Hex) {
  const lab = need()
  const [collateral, debt, price] = await Promise.all([
    read<bigint>(lab.lending, 'collateralOf', [user]), read<bigint>(lab.lending, 'debtOf', [user]), read<bigint>(lab.oracle, 'price'),
  ])
  const plan = liquidation(collateral, debt, price)
  // Interest accrues before the transaction is mined; the contract caps the amount at the debt.
  const amount = plan.shortfall === 0n ? debt + debt / 100n : plan.repay
  const receipt = await tx(`${name(liquidator)} liquidates ${name(user)}`, lab.lending, 'liquidate', [user, amount], liquidator)
  const flows = describe(receipt, lab).flows
  const repaid = flows.find((f) => f.token === 1)?.amount ?? 0n
  const seized = flows.find((f) => f.token === 0)?.amount ?? 0n
  return { repaid, seized, bonus: (seized * price) / WAD - repaid }
}

export const liquidate = (liquidator: Hex, user: Hex) => exclusive('Liquidating', () => doLiquidate(liquidator, user))

export interface CrashReport { lines: string[]; liquidated: number; badDebt: bigint }

/** Steps the oracle down and liquidates whatever becomes unhealthy. */
export const priceCrash = (stepPercent: number, onLine: (r: CrashReport) => void) =>
  exclusive('Crashing the price', async () => {
    const lab = need()
    const report: CrashReport = { lines: [], liquidated: 0, badDebt: 0n }
    const say = (line: string) => {
      report.lines = [...report.lines, line]
      onLine({ ...report })
    }
    let data = await readState(lab)
    if (!data.actors.some((a) => a.debt > 0n)) {
      for (const [i, collateral, ltv] of [[1, 10, 70], [2, 10, 50], [3, 5, 74]] as const) {
        const who = lab.actors[i]
        const borrow = (((e18(collateral) * data.price) / WAD) * BigInt(ltv)) / 100n
        await tx(`${name(who)} deposits ${collateral} WETH`, lab.lending, 'deposit', [e18(collateral)], who)
        await tx(`${name(who)} borrows ${wad(borrow)} USD`, lab.lending, 'borrow', [borrow], who)
        say(`${name(who)} opens a position: ${collateral} WETH collateral, ${wad(borrow)} USD debt (${ltv}% LTV)`)
      }
    }
    const start = data.price
    let price = start
    const written = new Set<string>()
    while (price > (start * 45n) / 100n) {
      price = (price * BigInt(100 - stepPercent)) / 100n
      await tx(`Oracle price set to ${wad(price)}`, lab.oracle, 'setPrice', [price], lab.actors[0])
      say(`Price falls to ${wad(price)} USD`)
      data = await readState(lab)
      for (const a of data.actors) {
        // Dust left after a partial liquidation cannot be liquidated usefully again.
        if (a.hf === undefined || a.hf >= WAD || written.has(a.address)) continue
        const liquidator = lab.actors[a.address === lab.actors[4] ? 3 : 4]
        const covered = liquidation(a.collateral, a.debt, price)
        if (covered.repay > 0n) {
          const r = await doLiquidate(liquidator, a.address)
          report.liquidated++
          say(`${name(a.address)} liquidated (health ${wad(a.hf, 3)}): ${name(liquidator)} repays ${wad(r.repaid)} USD, seizes ${wad(r.seized, 4)} WETH, bonus ${wad(r.bonus)} USD`)
        }
        if (covered.shortfall > 0n) {
          const left = await read<bigint>(lab.lending, 'debtOf', [a.address])
          written.add(a.address)
          report.badDebt += left
          say(`Bad debt: ${name(a.address)} still owes ${wad(left)} USD with no collateral left`)
        }
      }
    }
    say(`Done: ${report.liquidated} liquidation${report.liquidated === 1 ? '' : 's'}, ${report.badDebt ? `${wad(report.badDebt)} USD of bad debt` : 'no bad debt'}`)
    return report
  })
