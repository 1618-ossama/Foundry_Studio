import { bytesToHex, hexToBytes, recoverAddress, serializeTransaction, stringToBytes, keccak256, type Hex, type TransactionSerializable } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { decode, encode, encodeTx, int, type Item, type NodeTx } from './rlp'

const s = stringToBytes
const hex = (i: Item) => bytesToHex(encode(i))

describe('RLP', () => {
  // The examples of the ethereum.org page on RLP.
  it('encodes the published examples', () => {
    expect(hex(s('dog'))).toBe('0x83646f67')
    expect(hex([s('cat'), s('dog')])).toBe('0xc88363617483646f67')
    expect(hex(s(''))).toBe('0x80')
    expect(hex([])).toBe('0xc0')
    expect(hex(int(0))).toBe('0x80')
    expect(hex(Uint8Array.of(0))).toBe('0x00')
    expect(hex(int(15))).toBe('0x0f')
    expect(hex(int(1024))).toBe('0x820400')
    expect(hex([[], [[]], [[], [[]]]])).toBe('0xc7c0c1c0c3c0c1c0')
    const lorem = 'Lorem ipsum dolor sit amet, consectetur adipisicing elit'
    expect(hex(s(lorem))).toBe(`0xb838${bytesToHex(s(lorem)).slice(2)}`)
  })
  it('reads back what it writes', () => {
    const item: Item = [s('a'.repeat(300)), [int(1), []], s('')]
    expect(decode(encode(item))).toEqual(item)
  })
  it('refuses forms that are not canonical', () => {
    for (const bad of ['0x8105', '0xb800', '0x83646f', '0x0000', '0xb90000', '0xf800']) expect(() => decode(hexToBytes(bad as Hex)), bad).toThrow()
  })
})

// Anvil's first account, a key everybody knows. viem signs and serialises; this code has to agree.
const account = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80')
const to = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const base = { chainId: 31337, nonce: 3, gas: 90_000n, to, value: 5n, data: '0x1234' } as const
const list = [{ address: to as Hex, storageKeys: [`0x${'11'.repeat(32)}` as Hex] }]

async function check(tx: TransactionSerializable, more: Partial<NodeTx>) {
  const signed = await account.signTransaction(tx)
  const sig = await signatureOf(tx)
  const h = (n: bigint | number) => `0x${n.toString(16)}` as Hex
  const node: NodeTx = { type: '0x0', hash: keccak256(signed), from: account.address, to, chainId: h(31337), nonce: h(3), gas: h(90_000), value: h(5), input: '0x1234', ...sig, ...more }
  const e = encodeTx(node)
  expect(e.raw).toBe(signed)
  expect(e.hash).toBe(node.hash)
  expect(await recoverAddress({ hash: e.signingHash, signature: { r: node.r, s: node.s, yParity: e.yParity } })).toBe(account.address)
}
/** r, s and v as a node would report them. */
async function signatureOf(tx: TransactionSerializable) {
  const { parseTransaction } = await import('viem')
  const p = parseTransaction(await account.signTransaction(tx)) as { r: Hex; s: Hex; v?: bigint; yParity?: number }
  const v = p.v ?? BigInt(p.yParity!)
  return { r: p.r, s: p.s, v: `0x${v.toString(16)}` as Hex, ...(p.yParity === undefined || tx.type === 'legacy' ? {} : { yParity: `0x${p.yParity}` as Hex }) }
}

describe('transactions', () => {
  it('legacy, with the chain id of EIP-155', () => check({ ...base, type: 'legacy', gasPrice: 7n }, { type: '0x0', gasPrice: '0x7' }))
  it('access list', () => check({ ...base, type: 'eip2930', gasPrice: 7n, accessList: list }, { type: '0x1', gasPrice: '0x7', accessList: list }))
  it('EIP-1559', () => check({ ...base, type: 'eip1559', maxFeePerGas: 9n, maxPriorityFeePerGas: 2n }, { type: '0x2', maxFeePerGas: '0x9', maxPriorityFeePerGas: '0x2', accessList: [] }))
  it('blob', () => {
    const blobVersionedHashes = [`0x01${'ab'.repeat(31)}` as Hex]
    return check({ ...base, type: 'eip4844', maxFeePerGas: 9n, maxPriorityFeePerGas: 2n, maxFeePerBlobGas: 4n, blobVersionedHashes }, { type: '0x3', maxFeePerGas: '0x9', maxPriorityFeePerGas: '0x2', maxFeePerBlobGas: '0x4', blobVersionedHashes, accessList: [] })
  })
  it('set code', async () => {
    const auth = await account.signAuthorization({ address: to, chainId: 31337, nonce: 4 })
    const h = (n: number) => `0x${n.toString(16)}` as Hex
    await check(
      { ...base, type: 'eip7702', maxFeePerGas: 9n, maxPriorityFeePerGas: 2n, authorizationList: [auth] },
      { type: '0x4', maxFeePerGas: '0x9', maxPriorityFeePerGas: '0x2', accessList: [], authorizationList: [{ chainId: h(31337), address: to, nonce: h(4), yParity: h(auth.yParity!), r: auth.r, s: auth.s }] },
    )
  })
  it('is what viem serialises without a signature, before hashing', () => {
    const tx = { ...base, type: 'eip1559', maxFeePerGas: 9n, maxPriorityFeePerGas: 2n } as const
    const e = encodeTx({ type: '0x2', hash: '0x', from: account.address, to, chainId: '0x7a69', nonce: '0x3', gas: '0x15f90', value: '0x5', input: '0x1234', maxFeePerGas: '0x9', maxPriorityFeePerGas: '0x2', v: '0x0', r: '0x1', s: '0x1' })
    expect(e.signingHash).toBe(keccak256(serializeTransaction(tx)))
  })
})
