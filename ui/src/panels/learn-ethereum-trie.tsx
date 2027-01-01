// The state trie: proofs from the node, checked here against the block header. The walk is in lib/trie.ts.
import { useState } from 'react'
import { bytesToHex, getAddress, isAddress, keccak256, parseEther, toHex, type Hex } from 'viem'
import { AccountSelect, Badge, Button, Field, Input, KV, Note, Stat, Stats } from '../components/ui'
import { receiptOf, rpc } from '../lib/chain'
import { eth, int as fmt } from '../lib/format'
import { decode, toInt } from '../lib/rlp'
import { accountKey, decodeAccount, EMPTY_CODE, encodeAccount, forge, nibbles, slotKey, verifyProof, type Outcome } from '../lib/trie'
import { useRun } from './learn-common'
import type { LabView } from './learn-labs'
import { latestBlock, mine, nodeInfo, signer, Verdict, Wrap, type Block } from './learn-ethereum-parts'

interface Proof {
  address: Hex; balance: Hex; nonce: Hex; codeHash: Hex; storageHash: Hex; accountProof: Hex[]
  storageProof: { key: Hex; value: Hex; proof: Hex[] }[]
}

/**
 * A proof together with a header it belongs to. A block is mined first: Anvil's header leaves out
 * changes made without one (anvil_setBalance and the like), while its proofs include them.
 */
async function proofAt(address: Hex, slots: bigint[] = []): Promise<{ block: Block; proof: Proof }> {
  if ((await nodeInfo()).forkConfig.forkUrl) throw new Error('This node is a fork. Its block headers come from the real chain and do not match its proofs. Restart Anvil without a fork.')
  await mine()
  const block = await latestBlock()
  const proof = await rpc<Proof>('eth_getProof', address, slots.map((s) => toHex(s, { size: 32 })), block.number)
  return { block, proof }
}

/** The key as the path through the trie, with the nibbles each node uses up. */
function KeyPath({ path, outcome }: { path: string; outcome: Outcome }) {
  return (
    <div className="learn-eth-bytes" aria-label="Path through the trie">
      {outcome.steps.map((s, i) => <span key={i} className={i % 2 ? 'learn-eth-b' : 'learn-eth-a'} title={`node ${i + 1}`}>{path.slice(s.at, s.at + s.path.length)}</span>)}
      <span className="muted">{path.slice(outcome.steps.reduce((a, s) => Math.max(a, s.at + s.path.length), 0))}</span>
    </div>
  )
}

const PREFIX = ['extension, even number of nibbles', 'extension, odd number of nibbles', 'leaf, even number of nibbles', 'leaf, odd number of nibbles']

function Walk({ path, proof, outcome, rootName }: { path: string; proof: Hex[]; outcome: Outcome; rootName: string }) {
  let listed = 0
  return (
    <div className="stack">
      <KeyPath path={path} outcome={outcome} />
      <ol className="learn-eth-walk">
        {outcome.steps.map((s, i) => {
          const raw = s.hash ? proof[listed++] : undefined
          return (
            <li key={i}>
              <div className="row"><strong>Node {i + 1}</strong><Badge tone="info">{s.kind}</Badge><span className="muted">{s.size} bytes</span></div>
              {s.hash ? <div>hash <Wrap>{s.hash}</Wrap> <span className="muted">= {i ? 'the reference in the node above' : rootName}</span></div> : <div className="muted">Shorter than 32 bytes, so it is written inside its parent.</div>}
              {s.path && <div>nibbles <Wrap>{s.path}</Wrap>{s.flag !== undefined && <span className="muted"> · prefix {s.flag}: {PREFIX[s.flag]}</span>}</div>}
              <div>{s.note}</div>
              {raw && <details><summary>Node bytes</summary><pre className="output learn-output">{raw}</pre></details>}
            </li>
          )
        })}
      </ol>
      {outcome.status === 'invalid'
        ? <Note tone="warning">Check failed at node {outcome.at}. {outcome.why}</Note>
        : <Note tone="good">{outcome.status === 'found' ? 'Every hash matches, up to the root. The value is in the trie.' : `Every hash matches, and the key is absent. ${outcome.why}`}</Note>}
    </div>
  )
}

const Header = ({ block }: { block: Block }) => <KV rows={[['Block', fmt(block.number)], ['State root in its header', <Wrap>{block.stateRoot}</Wrap>]]} />

const AccountView: LabView = ({ onResult }) => {
  const [who, setWho] = useState('')
  const [out, setOut] = useState<{ block: Block; proof: Proof; outcome: Outcome; address: Hex }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    setOut(undefined)
    const address = (who || signer()) as Hex
    const { block, proof } = await proofAt(address)
    const outcome = verifyProof(block.stateRoot, accountKey(address), proof.accountProof)
    setOut({ block, proof, outcome, address })
    if (outcome.status === 'found') onResult({ nodes: String(proof.accountProof.length), items: String((decode(outcome.value) as unknown[]).length) })
  })
  const a = out?.outcome.status === 'found' ? decodeAccount(out.outcome.value) : undefined
  return (
    <div className="stack">
      <div className="row end"><AccountSelect label="Account" value={who} onValue={setWho} /><Button kind="primary" icon="play" disabled={busy} onClick={go}>Fetch and check the proof</Button></div>
      {box}
      {out && (
        <>
          <Header block={out.block} />
          <KV rows={[['Address', <Wrap>{out.address}</Wrap>], ['Keccak-256 of it: the key', <Wrap>{keccak256(out.address)}</Wrap>]]} />
          <Walk path={nibbles(accountKey(out.address))} proof={out.proof.accountProof} outcome={out.outcome} rootName="the state root" />
          {a && <KV rows={[
            ['nonce', String(a.nonce)],
            ['balance', `${a.balance} wei (${eth(a.balance)})`],
            ['storage root', <Wrap>{a.storageRoot}</Wrap>],
            ['code hash', <><Wrap>{a.codeHash}</Wrap>{a.codeHash === EMPTY_CODE && <span className="muted"> no code</span>}</>],
          ]} />}
        </>
      )}
    </div>
  )
}

const TamperView: LabView = ({ onResult }) => {
  const [who, setWho] = useState('')
  const [claim, setClaim] = useState('1000000')
  const [out, setOut] = useState<{ block: Block; proof: Proof; honest: Outcome; forged: Outcome; sent: Hex[]; address: Hex; other: Outcome }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    setOut(undefined)
    let balance: bigint
    try {
      balance = parseEther(claim.trim())
    } catch {
      throw new Error('Write the claimed balance as a number of ether')
    }
    const address = (who || signer()) as Hex
    const { block, proof } = await proofAt(address)
    const honest = verifyProof(block.stateRoot, accountKey(address), proof.accountProof)
    if (honest.status !== 'found') throw new Error('The proof of the node itself did not check. Mine a block and try again.')
    const sent = forge(proof.accountProof, encodeAccount({ ...decodeAccount(honest.value), balance }))
    const forged = verifyProof(block.stateRoot, accountKey(address), sent)
    // The honest proof against the header of the block before: the state has moved on.
    const before = (await rpc<Block>('eth_getBlockByNumber', toHex(BigInt(block.number) - 1n), false))!
    setOut({ block, proof, honest, forged, sent, address, other: verifyProof(before.stateRoot, accountKey(address), proof.accountProof) })
    if (forged.status === 'invalid') onResult({ failed: String(forged.at), nodes: String(sent.length) })
  })
  return (
    <div className="stack">
      <div className="row end">
        <AccountSelect label="Account" value={who} onValue={setWho} />
        <div className="learn-narrow"><Field label="Claimed balance (ether)"><Input mono value={claim} onValue={setClaim} /></Field></div>
        <Button kind="primary" icon="play" disabled={busy} onClick={go}>Forge and check</Button>
      </div>
      {box}
      {out && (
        <>
          <Header block={out.block} />
          <KV rows={[
            ['Proof from the node', <Verdict ok={out.honest.status === 'found'} yes="Accepted" no="Refused" />],
            ['Same proof, claimed balance in the last node', <Verdict ok={out.forged.status === 'found'} yes="Accepted" no="Refused" />],
            ['Proof from the node, root of the block before', out.other.status === 'found' ? <Badge tone="info">Accepted: this account did not change in that block</Badge> : <Badge tone="critical">Refused</Badge>],
          ]} />
          <Walk path={nibbles(accountKey(out.address))} proof={out.sent} outcome={out.forged} rootName="the state root" />
        </>
      )}
    </div>
  )
}

const SLOTS = 16
/** A constructor that writes 100 × (n + 1) into slot n and leaves no code behind. */
const WRITER = `0x${Array.from({ length: SLOTS }, (_, i) => `61${(100 * (i + 1)).toString(16).padStart(4, '0')}60${i.toString(16).padStart(2, '0')}55`).join('')}00` as Hex

const parseSlot = (s: string) => {
  if (!/^(\d{1,9}|0x[0-9a-f]{1,64})$/i.test(s.trim())) throw new Error('A slot is a whole number, such as 3')
  return BigInt(s.trim())
}

const StorageView: LabView = ({ values, onResult }) => {
  const [slot, setSlot] = useState(values.slot ?? '3')
  const [contract, setContract] = useState<Hex>()
  const [out, setOut] = useState<{ block: Block; proof: Proof; address: Hex; slot: bigint; account: Outcome; storage: Outcome }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    setOut(undefined)
    const s = parseSlot(slot)
    let address = contract
    // The chain may have been restarted or reverted since.
    if (!address || (await rpc<Hex>('eth_getStorageAt', address, '0x0', 'latest')) === `0x${'0'.repeat(64)}`) {
      const receipt = await receiptOf(await rpc<Hex>('eth_sendTransaction', { from: signer(), data: WRITER, gas: toHex(5_000_000) }))
      if (receipt.status === '0x0') throw new Error('The contract could not be created.')
      address = getAddress(receipt.contractAddress!)
      setContract(address)
    }
    const { block, proof } = await proofAt(address, [s])
    const account = verifyProof(block.stateRoot, accountKey(address), proof.accountProof)
    if (account.status !== 'found') throw new Error('The account proof did not check. Mine a block and try again.')
    const storage = verifyProof(decodeAccount(account.value).storageRoot, slotKey(s), proof.storageProof[0].proof)
    setOut({ block, proof, address, slot: s, account, storage })
    if (storage.status !== 'invalid') onResult({ value: String(storage.status === 'found' ? toInt(decode(storage.value) as Uint8Array) : 0n) })
  })
  const value = out && (out.storage.status === 'found' ? toInt(decode(out.storage.value) as Uint8Array) : 0n)
  return (
    <div className="stack">
      <div className="row end">
        <div className="learn-narrow"><Field label="Storage slot"><Input mono value={slot} onValue={setSlot} /></Field></div>
        <Button kind="primary" icon="play" disabled={busy} onClick={go}>{busy ? 'Working…' : 'Store and prove'}</Button>
      </div>
      {box}
      {out && (
        <>
          <Header block={out.block} />
          <Stats><Stat label="Proven value" value={String(value)} /><Stat label="Account proof" value={`${out.proof.accountProof.length} nodes`} /><Stat label="Storage proof" value={`${out.proof.storageProof[0].proof.length} nodes`} /></Stats>
          <KV rows={[['Contract', <Wrap>{out.address}</Wrap>], ['Storage root in its account', <Wrap>{out.proof.storageHash}</Wrap>], ['Keccak-256 of the slot number: the key', <Wrap>{bytesToHex(slotKey(out.slot))}</Wrap>]]} />
          <details><summary>First trie: from the state root to the account</summary><Walk path={nibbles(accountKey(out.address))} proof={out.proof.accountProof} outcome={out.account} rootName="the state root" /></details>
          <strong>Second trie: from the storage root to the slot</strong>
          <Walk path={nibbles(slotKey(out.slot))} proof={out.proof.storageProof[0].proof} outcome={out.storage} rootName="the storage root" />
        </>
      )}
    </div>
  )
}

const AbsentView: LabView = ({ values, onResult }) => {
  const [address, setAddress] = useState(values.address ?? '0x00000000000000000000000000000000000000aB')
  const [out, setOut] = useState<{ block: Block; proof: Proof; outcome: Outcome; address: Hex }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    setOut(undefined)
    const a = address.trim() as Hex
    if (!isAddress(a, { strict: false })) throw new Error('An address is 0x and 40 hexadecimal digits')
    const { block, proof } = await proofAt(a)
    const outcome = verifyProof(block.stateRoot, accountKey(a), proof.accountProof)
    setOut({ block, proof, outcome, address: a })
    if (outcome.status !== 'invalid') onResult({ answer: outcome.status === 'absent' ? 'absent' : 'present', balance: String(BigInt(proof.balance)) })
  })
  return (
    <div className="stack">
      <Field label="Address" hint="Any address that nothing was ever sent to"><Input mono value={address} onValue={setAddress} /></Field>
      <div><Button kind="primary" icon="play" disabled={busy} onClick={go}>Prove it is or is not there</Button></div>
      {box}
      {out && (
        <>
          <Header block={out.block} />
          <Stats><Stat label="In the state" value={out.outcome.status === 'found' ? 'Yes' : out.outcome.status === 'absent' ? 'No' : 'Unknown'} /><Stat label="Balance the node reports" value={`${BigInt(out.proof.balance)} wei`} /></Stats>
          <Walk path={nibbles(accountKey(out.address))} proof={out.proof.accountProof} outcome={out.outcome} rootName="the state root" />
        </>
      )}
    </div>
  )
}

export const TRIE_VIEWS = { account: AccountView, tamper: TamperView, storage: StorageView, absent: AbsentView }
