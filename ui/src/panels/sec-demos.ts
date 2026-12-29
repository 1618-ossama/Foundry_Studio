// Each demonstration runs the same attack against a flawed contract and its fix, on the local node.
// The contracts are those of samples/security-lab, and every number shown is read from the chain.
import { parseEther, type Hex } from 'viem'
import { deploy, ensureNode, read, RevertError, rpc, send, write, type Deployed } from '../lib/chain'
import { wad } from '../lib/format'
import { get, labContract } from '../store'

export interface Row { label: string; before: string; after: string }
export interface Side { exploited: boolean; summary: string; rows: Row[]; tx: Hex }
export interface Input { label: string; min: number; max: number; value: number; unit: string }
export interface Demo {
  id: string
  title: string
  idea: string
  inputs: Input[]
  /** Contract names, and the line in each that decides the outcome. */
  flawed: { contract: string; line: string }
  fixed: { contract: string; line: string }
  run: (values: number[]) => Promise<[flawed: Side, fixed: Side]>
}

const ether = (n: number) => parseEther(String(n))
const amount = (wei: bigint) => `${wad(wei, 4)} ETH`
const usd = (v: bigint) => `${wad(v)} USD`
const balance = async (a: Hex) => BigInt(await rpc<Hex>('eth_getBalance', a, 'latest'))

async function people() {
  await ensureNode()
  if ((await rpc<boolean>('anvil_getAutomine').catch(() => true)) === false)
    throw new Error('The node is not mining on every transaction. Switch Mining to "Automine" in the Node panel, then run this again.')
  const [alice, bob, carol] = get().accounts
  if (!carol) throw new Error('This needs three unlocked accounts. Start Anvil with at least 3.')
  return { alice, bob, carol }
}

async function reentrancy(name: string, deposited: bigint, stake: bigint): Promise<Side> {
  const { alice, bob, carol } = await people()
  const bank = await deploy(labContract(name), [], alice)
  await write(bank, 'deposit', [], bob, { value: deposited })
  const attacker = await deploy(labContract('ReentrancyAttacker'), [bank.address], carol, { label: 'Attacker' })
  const state = async () => ({ bank: await balance(bank.address), loot: await balance(attacker.address), owed: await read<bigint>(bank, 'balanceOf', [bob]) })
  const before = await state()
  const receipt = await write(attacker, 'attack', [], carol, { value: stake, force: true })
  const after = await state()
  const times = await read<bigint>(attacker, 'reentries')
  const exploited = after.bank < after.owed
  return {
    exploited, tx: receipt.transactionHash,
    summary: exploited
      ? `The attacker paid in ${amount(stake)} and took out ${amount(after.loot)}, re-entering ${times} time${times === 1n ? '' : 's'}. The bank owes Bob ${amount(after.owed)} and holds ${amount(after.bank)}.`
      : times === 0n
        ? `The attacker got its own ${amount(after.loot)} back and did not re-enter: the ${amount(after.bank)} left is less than its stake, so another payment would fail. A smaller stake works.`
        : `The attacker got its own ${amount(after.loot)} back and nothing more: by the time it re-entered, its balance was already zero.`,
    rows: [
      { label: 'Bank holds', before: amount(before.bank), after: amount(after.bank) },
      { label: 'Bank owes Bob', before: amount(before.owed), after: amount(after.owed) },
      { label: 'Attacker’s contract holds', before: amount(before.loot), after: amount(after.loot) },
    ],
  }
}

async function phishing(name: string, funds: bigint): Promise<Side> {
  const { alice, carol } = await people()
  const wallet = await deploy(labContract(name), [], alice)
  await send({ from: alice, to: wallet.address, value: `0x${funds.toString(16)}` })
  const bait = await deploy(labContract('FakeAirdrop'), [], carol)
  const state = async () => ({ wallet: await balance(wallet.address), thief: await balance(carol) })
  const before = await state()
  // Alice, the owner, signs this herself.
  const receipt = await write(bait, 'claim', [wallet.address], alice, { force: true })
  const after = await state()
  const exploited = after.wallet < before.wallet
  return {
    exploited, tx: receipt.transactionHash,
    summary: exploited
      ? `Alice only claimed an airdrop. Because she signed the transaction, the wallet took the airdrop contract for its owner and paid Carol ${amount(after.thief - before.thief)}.`
      : 'The wallet saw the airdrop contract calling, not Alice, and refused. The whole transaction reverted.',
    rows: [
      { label: 'Wallet holds', before: amount(before.wallet), after: amount(after.wallet) },
      { label: 'Carol has gained', before: amount(0n), after: amount(after.thief - before.thief) },
    ],
  }
}

async function oracle(name: string, trade: bigint): Promise<Side> {
  const { alice, carol } = await people()
  const pool = await deploy(labContract('SpotPool'), [], alice)
  const lender = await deploy(labContract(name), [pool.address], alice)
  const limit = async (d: Deployed) => {
    try {
      return await read<bigint>(d, 'maxBorrow', [10n ** 18n])
    } catch (e) {
      if (e instanceof RevertError && e.message.includes('PriceDeviation')) return undefined
      throw e
    }
  }
  const state = async () => ({ price: await read<bigint>(pool, 'price'), limit: await limit(lender) })
  const before = await state()
  const receipt = await write(pool, 'buyEth', [trade], carol)
  const after = await state()
  const rise = Math.round(Number(((after.price - before.price) * 1_000_000n) / before.price) / 100) / 100
  // The guarded lender tolerates 5% on purpose, so only more than that counts.
  const exploited = after.limit !== undefined && after.limit * 100n > before.limit! * 105n
  return {
    exploited, tx: receipt.transactionHash,
    summary: after.limit === undefined
      ? `One trade moved the price by ${rise}%. That is more than 5% away from the reference, so the lender refuses to lend at all.`
      : exploited
        ? `One trade moved the price by ${rise}%, and the lender believes it: the same collateral now borrows ${usd(after.limit)}. Against a real pool, the attacker then sells the ETH back and keeps the loan.`
        : `One trade moved the price by ${rise}%, too little to matter${name === 'GuardedLender' ? ' and within the 5% the lender allows' : ''}.`,
    rows: [
      { label: 'Pool price of 1 ETH', before: usd(before.price), after: usd(after.price) },
      { label: '1 ETH of collateral borrows', before: usd(before.limit!), after: after.limit === undefined ? 'refused' : usd(after.limit) },
    ],
  }
}

export const DEMOS: Demo[] = [
  {
    id: 'reentrancy', title: 'Reentrancy',
    idea: 'Bob has money in a bank. The attacker, a contract, deposits a little and withdraws it. Whenever it receives ether, it withdraws again.',
    inputs: [{ label: 'Bob’s deposit', min: 1, max: 40, value: 10, unit: 'ETH' }, { label: 'Attacker’s stake', min: 1, max: 10, value: 1, unit: 'ETH' }],
    flawed: { contract: 'VulnerableBank', line: 'msg.sender.call{value: amount}' },
    fixed: { contract: 'SafeBank', line: 'balanceOf[msg.sender] = 0;' },
    run: async ([deposit, stake]) => [await reentrancy('VulnerableBank', ether(deposit), ether(stake)), await reentrancy('SafeBank', ether(deposit), ether(stake))],
  },
  {
    id: 'origin', title: 'Phishing through tx.origin',
    idea: 'Alice owns a wallet contract. Carol talks her into calling `claim` on a fake airdrop, which asks the wallet to send everything to Carol.',
    inputs: [{ label: 'Wallet balance', min: 1, max: 50, value: 5, unit: 'ETH' }],
    flawed: { contract: 'OriginWallet', line: 'tx.origin == owner' },
    fixed: { contract: 'SenderWallet', line: 'msg.sender == owner' },
    run: async ([funds]) => [await phishing('OriginWallet', ether(funds)), await phishing('SenderWallet', ether(funds))],
  },
  {
    id: 'oracle', title: 'Spot price as an oracle',
    idea: 'A lender values collateral at the current price of a pool holding 100 ETH and 200,000 USD. One large purchase moves that price, just before borrowing.',
    inputs: [{ label: 'Attacker buys ETH for', min: 1, max: 400, value: 200, unit: 'thousand USD' }],
    flawed: { contract: 'SpotLender', line: 'pool.price()) / 1e18' },
    fixed: { contract: 'GuardedLender', line: 'revert PriceDeviation' },
    run: async ([thousands]) => [await oracle('SpotLender', ether(thousands * 1000)), await oracle('GuardedLender', ether(thousands * 1000))],
  },
]
