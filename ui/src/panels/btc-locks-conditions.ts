// The conditions of the Locks panel: their scripts, the ways to spend them, and the signed transaction for
// each way. Pure, with keys handed in.
import { schnorr, secp256k1 } from '@noble/curves/secp256k1'
import { bytesToHex, concatBytes, hexToBytes } from '@noble/curves/abstract/utils'
import { sha256 } from '@noble/hashes/sha2'
import { bech32, bech32m } from '@scure/base'
import { branchHash, controlBlock, leafHash, segwitSighash, serialize, sized, taprootSighash, tweak, tweakedKey, type Spend } from './btc-locks-sighash'

export const NAMES = ['Alice', 'Bob', 'Miner'] as const
export type Name = (typeof NAMES)[number]
export type Kind = 'multi' | 'cltv' | 'csv' | 'htlc' | 'tap'
/** How many blocks old the coin of the age lock has to be. */
export const AGE = 3
/** How far ahead of the chain a block height in a new coin lies. */
export const AHEAD = 6

export interface Coin { txid: string; vout: number; sats: number; /** Block height in the script, where there is one. */ lock: number }
export interface Keys { secret: Record<Name, Uint8Array>; /** Compressed, as SegWit v0 scripts hold them. */ pub: Record<Name, Uint8Array>; /** 32 bytes, as Taproot holds them. */ x: Record<Name, Uint8Array>; preimage: Uint8Array }
export function keysFrom(seed: string): Keys {
  const of = (what: string) => sha256(concatBytes(hexToBytes(seed), new TextEncoder().encode(what)))
  const by = (f: (n: Name) => Uint8Array) => Object.fromEntries(NAMES.map((n) => [n, f(n)])) as Record<Name, Uint8Array>
  const secret = by(of)
  return { secret, pub: by((n) => secp256k1.getPublicKey(secret[n], true)), x: by((n) => schnorr.getPublicKey(secret[n])), preimage: of('the secret') }
}

// Scripts

/** One operation or piece of data of a script, with how to read it. */
export interface Part { code: Uint8Array; text: string; note: string }
const OP = { IF: 0x63, ELSE: 0x67, ENDIF: 0x68, DROP: 0x75, EQUALVERIFY: 0x88, NUMEQUAL: 0x9c, SHA256: 0xa8, CHECKSIG: 0xac, CHECKMULTISIG: 0xae, CHECKLOCKTIMEVERIFY: 0xb1, CHECKSEQUENCEVERIFY: 0xb2, CHECKSIGADD: 0xba }
const op = (name: keyof typeof OP, note: string): Part => ({ code: Uint8Array.of(OP[name]), text: `OP_${name}`, note })
const push = (data: Uint8Array, text: string, note: string): Part => ({ code: sized(data), text: `<${text}>`, note })
/** A number as scripts write it: 1 to 16 are operations of their own, larger ones are little-endian data. */
export function num(n: number, note: string): Part {
  if (n >= 1 && n <= 16) return { code: Uint8Array.of(0x50 + n), text: String(n), note }
  const b: number[] = []
  for (let v = n; v > 0; v = Math.floor(v / 256)) b.push(v % 256)
  if (b.length && b[b.length - 1] & 0x80) b.push(0)
  return { code: sized(Uint8Array.from(b)), text: String(n), note }
}
export const bytesOf = (parts: Part[]) => concatBytes(...parts.map((p) => p.code))

/** The script of a SegWit v0 condition, or the two leaves of the Taproot one. */
export function scripts(kind: Kind, k: Keys, lock: number): Part[][] {
  const pub = (n: Name) => push(k.pub[n], `${n}'s key`, `${bytesToHex(k.pub[n]).slice(0, 10)}…`)
  const x = (n: Name) => push(k.x[n], `${n}'s key`, `${bytesToHex(k.x[n]).slice(0, 10)}…`)
  const hashed = () => push(sha256(k.preimage), 'hash of the secret', `${bytesToHex(sha256(k.preimage)).slice(0, 10)}…`)
  switch (kind) {
    case 'multi': return [[num(2, 'how many signatures are needed'), pub('Alice'), pub('Bob'), pub('Miner'), num(3, 'how many keys there are'), op('CHECKMULTISIG', 'true if two of the three keys have signed')]]
    case 'cltv': return [[num(lock, 'a block height'), op('CHECKLOCKTIMEVERIFY', 'fails unless the transaction has a lock time of at least this height'), op('DROP', 'removes the height again'), pub('Alice'), op('CHECKSIG', "true if Alice has signed")]]
    case 'csv': return [[num(AGE, 'a number of blocks'), op('CHECKSEQUENCEVERIFY', 'fails unless the input says it waited at least this many blocks'), op('DROP', 'removes the number again'), pub('Bob'), op('CHECKSIG', 'true if Bob has signed')]]
    case 'htlc': return [[
      op('IF', 'the spender chooses the branch'),
      op('SHA256', 'hashes what the spender gave'), hashed(), op('EQUALVERIFY', 'fails unless it is the secret'), pub('Bob'),
      op('ELSE', 'the other way'),
      num(lock, 'a block height'), op('CHECKLOCKTIMEVERIFY', 'fails before that height'), op('DROP', 'removes the height again'), pub('Alice'),
      op('ENDIF', 'the branches meet'), op('CHECKSIG', 'true if the key chosen above has signed'),
    ]]
    case 'tap': return [
      [op('SHA256', 'hashes what the spender gave'), hashed(), op('EQUALVERIFY', 'fails unless it is the secret'), x('Bob'), op('CHECKSIG', 'true if Bob has signed')],
      [x('Bob'), op('CHECKSIG', "counts 1 for Bob's signature, 0 for an empty one"), x('Miner'), op('CHECKSIGADD', "adds 1 for the miner's signature"), num(2, 'how many are needed'), op('NUMEQUAL', 'true if the count is 2')],
    ]
  }
}

/** The locking script of the coin and its address on the private chain. */
export function lockOf(kind: Kind, k: Keys, lock: number): { script: Uint8Array; address: string } {
  const [first, second] = scripts(kind, k, lock).map(bytesOf)
  if (kind !== 'tap') {
    const hash = sha256(first)
    return { script: concatBytes(Uint8Array.of(0, 32), hash), address: bech32.encode('bcrt', [0, ...bech32.toWords(hash)]) }
  }
  const { output } = tweak(k.x.Alice, rootOf(first, second))
  return { script: concatBytes(Uint8Array.of(0x51, 32), output), address: bech32m.encode('bcrt', [1, ...bech32m.toWords(output)]) }
}
export const rootOf = (first: Uint8Array, second: Uint8Array) => branchHash(leafHash(first), leafHash(second))

// Ways to spend

/** One item of a witness, and what it is. */
export interface Item { what: string; data: Uint8Array }
export interface Way {
  id: string
  title: string
  /** What is tried, before the node has said anything about it. */
  text: string
  /** Whom the coin is paid to. */
  to: Name
  version?: number
  locktime?: (c: Coin, height: number) => number
  sequence?: number
  /** The Taproot leaf used; missing for the key path. */
  leaf?: number
  /** A script that the coin does not commit to, shown in place of one that it does. */
  forged?: (k: Keys) => Uint8Array
  witness: (sign: (who: Name) => Item, k: Keys) => Item[]
  /** Why the script refuses it, for the ways that are not allowed. */
  why?: string
}

const item = (what: string, data: Uint8Array = new Uint8Array()): Item => ({ what, data })
const empty = (what: string) => item(what)
const secretOf = (k: Keys) => item('the secret', k.preimage)
const wrong = (k: Keys) => item('a wrong secret', sha256(k.preimage))
const branch = (first: boolean) => (first ? item('1: take the first branch', Uint8Array.of(1)) : empty('empty: take the other branch'))
const extra = empty('empty: OP_CHECKMULTISIG takes one item too many')
const two = (a: Name, b: Name): Way => ({ id: `${a}-${b}`.toLowerCase(), title: `${a} and ${b}`, text: `Both sign, in the order of their keys in the script.`, to: b === 'Miner' ? a : b, witness: (sign) => [extra, sign(a), sign(b)] })

export const WAYS: Record<Kind, Way[]> = {
  multi: [
    two('Alice', 'Bob'), two('Alice', 'Miner'), two('Bob', 'Miner'),
    { id: 'alone', title: 'Alice alone', text: 'One signature, and an empty item where the second would be.', to: 'Alice', witness: (sign) => [extra, sign('Alice'), empty('empty: no second signature')], why: 'The script asks for two signatures. One is not enough, however good it is.' },
    { id: 'twice', title: "Alice's signature twice", text: 'The same signature fills both places.', to: 'Alice', witness: (sign) => { const s = sign('Alice'); return [extra, s, s] }, why: 'Each key counts once. The second copy is checked against the keys after Alice, and matches none of them.' },
    { id: 'order', title: 'Bob and Alice, swapped', text: 'Two good signatures, Bob first.', to: 'Bob', witness: (sign) => [extra, sign('Bob'), sign('Alice')], why: 'OP_CHECKMULTISIG goes through the keys once. The signatures must be in the same order as their keys.' },
  ],
  cltv: [
    { id: 'alice', title: 'Alice, with the lock time set to that height', text: 'The transaction says that it is not valid before the height in the script.', to: 'Alice', locktime: (c) => c.lock, witness: (sign) => [sign('Alice')] },
    { id: 'now', title: 'Alice, claiming the current height', text: 'The lock time of the transaction is the newest block, so a node has no reason to make it wait.', to: 'Alice', locktime: (c, h) => Math.min(h, c.lock - 1), witness: (sign) => [sign('Alice')], why: 'The script compares its height with the lock time of the transaction, and the lock time is lower. A script cannot see the chain: it sees what the transaction says, and the node makes sure that this is true.' },
    { id: 'final', title: 'Alice, with the lock time switched off', text: 'The sequence number 0xffffffff tells nodes to ignore the lock time of the transaction.', to: 'Alice', locktime: (c) => c.lock, sequence: 0xffffffff, witness: (sign) => [sign('Alice')], why: 'An ignored lock time would make the check worthless, so the opcode fails when the input switches it off.' },
    { id: 'bob', title: 'Bob, after the height', text: "The lock time is right and Bob signs.", to: 'Bob', locktime: (c) => c.lock, witness: (sign) => [sign('Bob')], why: "Waiting opens the coin to Alice's key only. Bob's signature does not fit it." },
  ],
  csv: [
    { id: 'bob', title: `Bob, saying that he waited ${AGE} blocks`, text: `The sequence number of the input is ${AGE}: the coin must have at least that age.`, to: 'Bob', sequence: AGE, witness: (sign) => [sign('Bob')] },
    { id: 'none', title: 'Bob, saying nothing about the age', text: 'The sequence number is 0, so a node does not make the transaction wait.', to: 'Bob', sequence: 0, witness: (sign) => [sign('Bob')], why: 'The input claims an age of 0 blocks, which is less than the script asks for. The script relies on the claim, and the node holds the spender to it.' },
    { id: 'old', title: 'Bob, in a transaction of version 1', text: 'Relative lock times only have a meaning from version 2 on.', to: 'Bob', version: 1, sequence: AGE, witness: (sign) => [sign('Bob')], why: 'In a version 1 transaction the sequence number is not an age, so the opcode fails.' },
    { id: 'alice', title: 'Alice, after the wait', text: 'The age is right and Alice signs.', to: 'Alice', sequence: AGE, witness: (sign) => [sign('Alice')], why: "Only Bob's key is in the script." },
  ],
  htlc: [
    { id: 'claim', title: 'Bob, with the secret', text: 'Bob shows the secret and signs.', to: 'Bob', witness: (sign, k) => [sign('Bob'), secretOf(k), branch(true)] },
    { id: 'refund', title: 'Alice takes it back after the timeout', text: 'Alice takes the other branch. The lock time of the transaction is the height in the script.', to: 'Alice', locktime: (c) => c.lock, witness: (sign) => [sign('Alice'), branch(false)] },
    { id: 'guess', title: 'Bob, with a wrong secret', text: 'Bob signs, but shows other bytes.', to: 'Bob', witness: (sign, k) => [sign('Bob'), wrong(k), branch(true)], why: 'The hash of these bytes is not the hash in the script.' },
    { id: 'thief', title: 'Alice, with the secret', text: 'Alice has seen the secret and takes the first branch.', to: 'Alice', witness: (sign, k) => [sign('Alice'), secretOf(k), branch(true)], why: "The secret is not enough. The first branch also asks for Bob's signature, so watching the secret go by gives nobody else the coin." },
    { id: 'early', title: 'Alice, taking the refund without a lock time', text: 'Alice takes the refund branch in a transaction that claims no height.', to: 'Alice', witness: (sign) => [sign('Alice'), branch(false)], why: 'The refund branch asks for a lock time of at least its height. The transaction claims none.' },
  ],
  tap: [
    { id: 'key', title: 'Alice, with the key alone', text: 'One signature for the key in the coin. No script is shown.', to: 'Alice', witness: (sign) => [sign('Alice')] },
    { id: 'secret', title: 'Leaf 1: Bob, with the secret', text: 'Bob shows the first script and satisfies it.', to: 'Bob', leaf: 0, witness: (sign, k) => [sign('Bob'), secretOf(k)] },
    { id: 'pair', title: 'Leaf 2: Bob and the miner together', text: 'Both sign, and show the second script.', to: 'Bob', leaf: 1, witness: (sign) => [sign('Miner'), sign('Bob')] },
    { id: 'thief', title: 'Bob, with the key alone', text: 'Bob signs where only one signature for the key in the coin is expected.', to: 'Bob', witness: (sign) => [sign('Bob')], why: "The key in the coin was made from Alice's key. Bob has to show one of the scripts." },
    { id: 'guess', title: 'Leaf 1 with a wrong secret', text: 'Bob signs, but shows other bytes.', to: 'Bob', leaf: 0, witness: (sign, k) => [sign('Bob'), wrong(k)], why: 'The hash of these bytes is not the hash in the script.' },
    { id: 'one', title: 'Leaf 2 with the miner alone', text: "Bob's place is left empty.", to: 'Miner', leaf: 1, witness: (sign) => [sign('Miner'), empty("empty: no signature of Bob's")], why: 'The count is 1 and the script asks for 2.' },
    { id: 'forged', title: 'A script that is not in the tree', text: 'The miner shows a script that asks for the miner only, with the proof that belongs to leaf 1.', to: 'Miner', leaf: 0, forged: (k) => bytesOf([push(k.x.Miner, "Miner's key", ''), op('CHECKSIG', '')]), witness: (sign) => [sign('Miner')], why: 'The coin commits to two scripts. The hashes of any other one do not add up to the key in the coin, so it is not even run.' },
  ],
}

/** The transaction of one way to spend, signed. `height` is the newest block; `payTo` the locking script paid to. */
export function build(kind: Kind, way: Way, coin: Coin, k: Keys, height: number, payTo: Uint8Array, fee: number) {
  const tx: Spend = {
    version: way.version ?? 2, locktime: way.locktime?.(coin, height) ?? 0,
    inputs: [{ txid: coin.txid, vout: coin.vout, sequence: way.sequence ?? 0xfffffffd }],
    outputs: [{ sats: coin.sats - fee, script: payTo }],
  }
  const own = { sats: coin.sats, script: lockOf(kind, k, coin.lock).script }
  const all = scripts(kind, k, coin.lock).map(bytesOf)
  let items: Item[]
  if (kind !== 'tap') {
    const hash = segwitSighash(tx, 0, all[0], coin.sats)
    const sign = (who: Name) => item(`${who}'s signature`, concatBytes(secp256k1.sign(hash, k.secret[who]).toDERRawBytes(), Uint8Array.of(1)))
    items = [...way.witness(sign, k), item('the script', all[0])]
  } else if (way.leaf === undefined) {
    const hash = taprootSighash(tx, 0, [own])
    // A key path signature is for the tweaked key. Bob's try uses his own, tweaked the same way.
    const sign = (who: Name) => item(`${who}'s signature`, schnorr.sign(hash, tweakedKey(k.secret[who], rootOf(all[0], all[1]))))
    items = way.witness(sign, k)
  } else {
    const script = way.forged?.(k) ?? all[way.leaf]
    const hash = taprootSighash(tx, 0, [own], 0, leafHash(script))
    const sign = (who: Name) => item(`${who}'s signature`, schnorr.sign(hash, k.secret[who]))
    const proof = controlBlock(k.x.Alice, tweak(k.x.Alice, rootOf(all[0], all[1])).parity, [leafHash(all[1 - way.leaf])])
    items = [...way.witness(sign, k), item(way.forged ? 'a script of the miner' : 'the leaf script', script), item("proof: Alice's internal key and the other leaf's hash", proof)]
  }
  tx.inputs[0].witness = items.map((i) => i.data)
  return { hex: bytesToHex(serialize(tx)), items, spent: own, witnessBytes: items.reduce((n, i) => n + sized(i.data).length, 1) }
}
