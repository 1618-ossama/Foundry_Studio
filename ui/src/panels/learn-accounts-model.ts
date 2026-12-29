// The rollup's state as anybody can compute it from the posted transactions, matching Rollup.sol,
// and how an EIP-7702 delegation reads.
import { encodeAbiParameters, keccak256, parseAbiParameters, type Hex } from 'viem'

export interface Leaf { owner: Hex; balance: bigint; exited: bigint; nonce: bigint }
/** To oneself means: move the amount out to the main chain. */
export interface Move { from: number; to: number; amount: bigint }

const LEAF = parseAbiParameters('address, uint256, uint256, uint256')
const PAIR = parseAbiParameters('bytes32, bytes32')
export const leafHash = (l: Leaf) => keccak256(encodeAbiParameters(LEAF, [l.owner, l.balance, l.exited, l.nonce]))
const node = (a: Hex, b: Hex) => keccak256(encodeAbiParameters(PAIR, [a, b]))

/** Four accounts, a tree of height two. */
export function rootOf(leaves: Leaf[]): Hex {
  const [a, b, c, d] = leaves.map(leafHash)
  return node(node(a, b), node(c, d))
}
/** The leaf beside, then the hash of the other pair. */
export function proofOf(leaves: Leaf[], slot: number): [Hex, Hex] {
  const h = leaves.map(leafHash), other = slot < 2 ? 2 : 0
  return [h[slot ^ 1], node(h[other], h[other + 1])]
}

/** The state after one transaction. Signatures are the contract's and the sequencer's to check. */
export function apply(leaves: Leaf[], t: Move): Leaf[] {
  if (leaves[t.from].balance < t.amount) throw new Error(`Account ${t.from} does not hold enough.`)
  const next = leaves.map((l) => ({ ...l }))
  next[t.from].balance -= t.amount
  next[t.from].nonce++
  if (t.to === t.from) next[t.from].exited += t.amount
  else next[t.to].balance += t.amount
  return next
}

/** The state after each transaction. */
export function replay(genesis: Leaf[], txs: Move[]): Leaf[][] {
  const states: Leaf[][] = []
  txs.forEach((t, i) => states.push(apply(states[i - 1] ?? genesis, t)))
  return states
}

/** What the contract needs to execute transaction `index` again. */
export function witness(genesis: Leaf[], txs: Move[], index: number) {
  const before = index ? replay(genesis, txs.slice(0, index))[index - 1] : genesis
  const t = txs[index], sender = before[t.from]
  // The receiver is proved against the tree in which the sender has already paid.
  const paid = before.map((l, i) => (i !== t.from ? l : { ...l, balance: l.balance - t.amount, nonce: l.nonce + 1n, exited: t.to === t.from ? l.exited + t.amount : l.exited }))
  return { sender, senderProof: proofOf(before, t.from), receiver: paid[t.to], receiverProof: proofOf(paid, t.to) }
}

/** The address an account's code delegates to (EIP-7702: 0xef0100 and 20 bytes), if it does. */
export const delegateOf = (code: string): Hex | undefined => (/^0xef0100[0-9a-f]{40}$/i.test(code) ? `0x${code.slice(8)}` : undefined)
