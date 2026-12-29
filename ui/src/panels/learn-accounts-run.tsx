// Sending for the account and rollup experiments, and the table of what was sent. Every attempt is
// mined, the refused ones too: the chain itself says no, and the gas is paid.
import type { ReactNode } from 'react'
import { parseEther, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import lab from '../lab/accounts.json'
import { Badge, Button, Hash, Note } from '../components/ui'
import { decodeRevert } from '../lib/abi'
import { callTree, deploy, encode, rpc, send } from '../lib/chain'
import { eth, int } from '../lib/format'
import { get, openTx } from '../store'
import type { Contract, RpcReceipt, TxRequest } from '../types'

export type Name = keyof typeof lab.contracts
export const contract = (name: Name) => ({ name, ...lab.contracts[name], lab: true }) as unknown as Contract
const ALL = (Object.keys(lab.contracts) as Name[]).map(contract)

export const put = (name: Name, args: unknown[] = [], value?: bigint) => deploy(contract(name), args, get().accounts[0], { value })
/** A key made for one experiment. It holds nothing until the experiment sends it something. */
export const fresh = () => privateKeyToAccount(generatePrivateKey())
export const node = (i: number) => get().accounts[i]
export const balance = async (a: Hex) => BigInt(await rpc<Hex>('eth_getBalance', a, 'latest'))
export const nonceOf = async (a: Hex) => Number(await rpc<Hex>('eth_getTransactionCount', a, 'latest'))
export const chainId = async () => Number(await rpc<Hex>('eth_chainId'))
export const feeOf = (r: RpcReceipt) => BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice)

export function ether(text: string): bigint {
  if (!/^\s*\d+(\.\d{1,18})?\s*$/.test(text)) throw new Error('Enter an amount in ETH, such as 0.4.')
  return parseEther(text.trim())
}

export interface Sent { what: string; ok: boolean; reason?: string; receipt: RpcReceipt }

const PLAIN: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^OverDailyLimit\((\d+)\)$/, (m) => `over the daily limit: ${eth(m[1])} is left today`],
  [/^SecondKeyCanOnlySendEther/, () => 'the second key may only send ether'],
  [/^BadSignature/, () => 'the signature is not from a key of this account for this message'],
  [/^OnlyMyself/, () => 'only the account itself may call this'],
  [/^FailedOp\(\d+, "?(.*?)"?\)$/, (m) => `the entry point refused the operation: ${m[1]}`],
]
const explain = (reason: string) => PLAIN.reduce((s, [at, say]) => (at.test(s) ? say(s.match(at)!) : s), reason)

export async function attempt(what: string, tx: TxRequest): Promise<Sent> {
  const receipt = await send(tx, { force: true })
  if (receipt.status === '0x1') return { what, ok: true, receipt }
  const output = (await callTree(receipt.transactionHash)).output
  return { what, ok: false, reason: explain(decodeRevert(output, ALL) ?? 'no reason given'), receipt }
}

export const call = (what: string, to: { address: Hex; contract: Contract }, fn: string, args: unknown[], from = node(0), value?: bigint) =>
  attempt(what, { from, to: to.address, data: encode(to.contract, fn, args), value: value ? `0x${value.toString(16)}` : undefined })

/** For setting an experiment up, where a refusal is a fault. */
export async function must(sent: Promise<Sent>) {
  const s = await sent
  if (!s.ok) throw new Error(`${s.what} failed: ${s.reason}`)
  return s
}
export const pay = (to: Hex, value: bigint, from = node(0)) => must(attempt('Send ether', { from, to, value: `0x${value.toString(16)}` }))

export function Log({ rows }: { rows: Sent[] }) {
  if (!rows.length) return null
  return (
    <table className="table acc-log" aria-label="Transactions">
      <thead><tr><th>Transaction</th><th>Result</th><th>Gas</th><th>Hash</th></tr></thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={r.receipt.transactionHash + i}>
            <td>{r.what}</td>
            <td>{r.ok ? <Badge tone="good">Done</Badge> : <><Badge tone="critical">Refused</Badge> <span className="acc-why">{r.reason}</span></>}</td>
            <td className="mono">{int(r.receipt.gasUsed)}</td>
            <td><Hash value={r.receipt.transactionHash} label={false} /> <Button small kind="ghost" icon="eye" aria-label={`Open transaction ${i + 1}`} onClick={() => openTx(r.receipt.transactionHash)} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export async function dayAhead() {
  await rpc('evm_increaseTime', 86_400)
  await rpc('evm_mine')
}
export const ClockNote = () => <Note>The clock of this node is now ahead, and stays so until Anvil is restarted.</Note>

export const Go = ({ busy, onClick, children }: { busy: boolean; onClick: () => unknown; children: ReactNode }) => (
  <div><Button kind="primary" icon="play" disabled={busy} onClick={onClick}>{busy ? 'Working…' : children}</Button></div>
)
