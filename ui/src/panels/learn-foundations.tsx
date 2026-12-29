// Widgets for what both chains are built on. The calculations are in lib/foundations.ts.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { stringToBytes, toHex, type Hex } from 'viem'
import { Badge, Button, cx, Field, Input, KV, Note, Select, Stat, Stats } from '../components/ui'
import * as f from '../lib/foundations'
import { int } from '../lib/format'
import { tool, useRun } from './learn-common'
import type { FoundationView, Results, WidgetProps } from './learn-types'

type View = (p: { values: Record<string, string>; onResult: (r: Results) => void }) => ReactNode
const Wrap = ({ children }: { children: ReactNode }) => <code className="learn-wrap">{children}</code>
const Area = ({ rows, value, onValue }: { rows: number; value: string; onValue: (v: string) => void }) => <textarea className="input mono" spellCheck={false} rows={rows} value={value} onChange={(e) => onValue(e.target.value)} />
const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`
const verdict = (ok: boolean, yes = 'Valid', no = 'Not valid') => <Badge tone={ok ? 'good' : 'critical'}>{ok ? yes : no}</Badge>
const LEARNING_KEY = <Note>These keys are for learning. Never type a private key or seed phrase that holds money into a program like this one.</Note>
/** Tries nonces without blocking the page, until one fits or `gone` says to stop. */
async function mine(data: string, zeros: number, gone: () => boolean, progress?: (n: number) => void) {
  for (let from = 0; !gone(); from += 2000) {
    const found = f.search(data, zeros, from, 2000)
    if (found) return found
    progress?.(from + 2000)
    await new Promise((r) => setTimeout(r))
  }
  return null
}
function useGone() {
  const gone = useRef(false)
  useEffect(() => { gone.current = false; return () => void (gone.current = true) }, [])
  return gone
}

const HashView: View = ({ values, onResult }) => {
  const [name, setName] = useState<f.HashName>('sha256'), [a, setA] = useState(values.first ?? 'hello'), [b, setB] = useState(values.second ?? 'hellp')
  const [out, setOut] = useState<{ a: Hex; b: Hex; n: number }>()
  const go = () => {
    const [x, y] = [a, b].map((t) => f.HASHES[name].f(stringToBytes(t))), n = f.differing(x, y)
    setOut({ a: x, b: y, n })
    onResult({ differ: String(n), bytes: String(x.length / 2 - 1) })
  }
  const marked = (h: Hex, other: Hex) => <code className="learn-wrap">{[...h.slice(2)].map((c, i) => <span key={i} className={c === other[i + 2] ? 'muted' : ''}>{c}</span>)}</code>
  return (
    <div className="stack">
      <Field label="Hash function" hint={`Used by ${f.HASHES[name].use}`}><Select value={name} onValue={(v) => { setName(v as f.HashName); setOut(undefined) }} options={Object.entries(f.HASHES).map(([value, h]) => ({ value, label: h.title }))} /></Field>
      <Field label="First text"><Input mono value={a} onValue={setA} /></Field>
      <Field label="Second text"><Input mono value={b} onValue={setB} /></Field>
      <div><Button kind="primary" icon="play" onClick={go}>Hash both</Button></div>
      {out && <><Stats><Stat label="Bits that differ" value={`${out.n} of ${(out.a.length - 2) * 4}`} /></Stats><KV rows={[['First', marked(out.a, out.b)], ['Second', marked(out.b, out.a)]]} /></>}
    </div>
  )
}

const SearchView: View = ({ values, onResult }) => {
  const [text, setText] = useState(values.text ?? 'block 1: '), [zeros, setZeros] = useState(values.zeros ?? '16')
  const [tried, setTried] = useState(0), [out, setOut] = useState<{ nonce: number; hash: Hex; ms: number; zeros: number }>()
  const { busy, run, box } = useRun(), gone = useGone(), stop = useRef(false)
  const go = () => run(async () => {
    const z = Number(zeros)
    if (!Number.isInteger(z) || z < 1 || z > 24) throw new Error('Choose 1 to 24 zero bits. Every further bit doubles the work.')
    stop.current = false
    setOut(undefined)
    setTried(0)
    const t = performance.now(), found = await mine(text, z, () => gone.current || stop.current, setTried)
    if (!found) return
    setOut({ ...found, ms: performance.now() - t, zeros: z })
    onResult({ expected: String(2 ** z), tries: String(found.nonce + 1) })
  })
  return (
    <div className="stack">
      <Field label="Text"><Input mono value={text} onValue={setText} /></Field>
      <div className="row end">
        <div className="learn-narrow"><Field label="Zero bits wanted"><Input mono type="number" min={1} max={24} value={zeros} onValue={setZeros} /></Field></div>
        <Button kind="primary" icon="play" disabled={busy} onClick={go}>Search for a nonce</Button>
        {busy && <Button icon="stop" onClick={() => (stop.current = true)}>Stop</Button>}
      </div>
      {box}
      {busy && <div className="muted" role="status">{int(tried)} tried…</div>}
      {out && (
        <>
          <Stats><Stat label="Tries" value={int(out.nonce + 1)} /><Stat label="Expected on average" value={int(2 ** out.zeros)} /><Stat label="Time" value={`${Math.round(out.ms)} ms`} /></Stats>
          <KV rows={[['Text hashed', <Wrap>{text}{out.nonce}</Wrap>], ['SHA-256, twice', <Wrap>{out.hash}</Wrap>]]} />
        </>
      )}
    </div>
  )
}

const KeysView: View = ({ values, onResult }) => {
  const [key, setKey] = useState(values.key ?? '1'), [id, setId] = useState<f.Identity>()
  const { run, box } = useRun()
  const go = () => run(async () => { setId(undefined); const i = f.identity(f.parseKey(key)); setId(i); onResult({ ethereum: i.ethereum, prefix: i.compressed.slice(0, 4) }) })
  return (
    <div className="stack">
      {LEARNING_KEY}
      <Field label="Private key" hint="A number, decimal or 0x…"><Input mono value={key} onValue={setKey} /></Field>
      <div><Button kind="primary" icon="play" onClick={go}>Derive</Button></div>
      {box}
      {id && <KV rows={[
        ['Public key, x', <Wrap>{id.x}</Wrap>], ['Public key, y', <Wrap>{id.y}</Wrap>], ['Compressed', <Wrap>{id.compressed}</Wrap>],
        ['Ethereum address', <Wrap>{id.ethereum}</Wrap>], ['Bitcoin, original', <Wrap>{id.legacy}</Wrap>], ['Bitcoin, SegWit', <Wrap>{id.segwit}</Wrap>], ['Bitcoin, Taproot', <Wrap>{id.taproot}</Wrap>],
      ]} />}
    </div>
  )
}

const SignatureView: View = ({ values, onResult }) => {
  const [message, setMessage] = useState(values.message ?? 'pay Bob 1 coin'), [received, setReceived] = useState(values.received ?? 'pay Bob 9 coins'), [key, setKey] = useState(values.key ?? '123456789')
  const [out, setOut] = useState<{ id: f.Identity; ecdsa: f.Signature; schnorr: Hex; received: string; ok: [boolean, boolean]; address: Hex | null }>()
  const { run, box } = useRun()
  const go = () => run(async () => {
    setOut(undefined)
    const id = f.identity(f.parseKey(key)), ecdsa = f.signEcdsa(message, id.key), schnorr = f.signSchnorr(message, id.key), address = f.recover(received, ecdsa)
    setOut({ id, ecdsa, schnorr, received, address, ok: [f.verifyEcdsa(received, ecdsa, id.compressed), f.verifySchnorr(received, schnorr, id.x)] })
    onResult({ recovered: address === id.ethereum ? 'same' : address ? 'other' : 'none' })
  })
  return (
    <div className="stack">
      <Field label="Private key"><Input mono value={key} onValue={setKey} /></Field>
      <Field label="Message signed"><Input value={message} onValue={setMessage} /></Field>
      <Field label="Message received" hint="Make it the same as the one signed, and check again"><Input value={received} onValue={setReceived} /></Field>
      <div><Button kind="primary" icon="play" onClick={go}>Sign and check</Button></div>
      {box}
      {out && (
        <table className="table">
          <thead><tr><th>Scheme</th><th>Signature</th><th>For the message received</th></tr></thead>
          <tbody>
            <tr><td>ECDSA<div className="muted">Ethereum, Bitcoin before Taproot</div></td><td className="learn-wrap mono">r {out.ecdsa.r}<br />s {out.ecdsa.s}</td><td>{verdict(out.ok[0])}</td></tr>
            <tr><td>Schnorr<div className="muted">Bitcoin Taproot</div></td><td className="learn-wrap mono">{out.schnorr}</td><td>{verdict(out.ok[1])}</td></tr>
            <tr><td>Recovery<div className="muted">What <code>ecrecover</code> does</div></td><td className="learn-wrap mono">{out.address ?? 'no address'}</td><td>{verdict(out.address === out.id.ethereum, "The signer's address", 'Not the signer')}</td></tr>
          </tbody>
        </table>
      )}
    </div>
  )
}

const NonceView: View = ({ values, onResult }) => {
  const [key, setKey] = useState(values.key ?? '123456789'), [second, setSecond] = useState('4242')
  const [out, setOut] = useState<{ a: f.Signature; b: f.Signature; found: Hex | null }>()
  const { run, box } = useRun(), [m1, m2] = ['pay Alice 1 coin', 'pay Bob 2 coins']
  const go = () => run(async () => {
    setOut(undefined)
    const k = f.parseKey(key), a = f.signWithNonce(m1, k, 4242n), b = f.signWithNonce(m2, k, BigInt(f.parseKey(second)))
    const found = f.keyFromReuse(m1, a, m2, b)
    setOut({ a, b, found })
    onResult({ found: found ? String(BigInt(found)) : 'none' })
  })
  return (
    <div className="stack">
      <Field label="Private key"><Input mono value={key} onValue={setKey} /></Field>
      <Field label="Number used for the second signature" hint="The first one uses 4242"><Input mono value={second} onValue={setSecond} /></Field>
      <div><Button kind="primary" icon="play" onClick={go}>Sign twice, then attack</Button></div>
      {box}
      {out && <KV rows={[
        [`“${m1}”`, <div className="mono learn-wrap">r {out.a.r}<br />s {out.a.s}</div>], [`“${m2}”`, <div className="mono learn-wrap">r {out.b.r}<br />s {out.b.s}</div>],
        ['Same r', out.a.r === out.b.r ? 'Yes: the same number was used' : 'No'],
        ['Private key found', out.found ? <><Badge tone="critical">Found</Badge> <Wrap>{String(BigInt(out.found))}</Wrap></> : <Badge tone="good">Not possible this way</Badge>],
      ]} />}
    </div>
  )
}

const PHRASE_SIZE = [['16', '12 words'], ['32', '24 words']] as const
const SeedView: View = ({ onResult }) => {
  const [size, setSize] = useState('16'), [out, setOut] = useState<{ entropy: Hex; phrase: ReturnType<typeof f.phrase>; last: number }>()
  const go = () => {
    const entropy = toHex(crypto.getRandomValues(new Uint8Array(Number(size)))), phrase = f.phrase(entropy)
    const last = f.lastWords(phrase.text)
    setOut({ entropy, phrase, last })
    onResult({ last: String(last), words: String(phrase.words.length) })
  }
  return (
    <div className="stack">
      <div className="row end">
        <div className="learn-narrow"><Field label="Length"><Select value={size} onValue={setSize} options={PHRASE_SIZE.map(([value, label]) => ({ value, label }))} /></Field></div>
        <Button kind="primary" icon="play" onClick={go}>Make a phrase</Button>
      </div>
      {out && (
        <>
          <Note>Made here for this experiment, and shown on a screen. Do not keep money under it.</Note>
          <KV rows={[['Entropy', <Wrap>{out.entropy}</Wrap>], ['Words that can stand last', `${out.last} of 2,048`]]} />
          <table className="table">
            <thead><tr><th>#</th><th>Word</th><th>Number</th><th>11 bits</th></tr></thead>
            <tbody>{out.phrase.words.map((w, i) => <tr key={i}><td className="muted">{i + 1}</td><td><b>{w.word}</b></td><td className="mono">{w.index}</td><td className="mono">{w.bits.slice(0, 11 - w.checksum)}<b className="good" title="Checksum">{w.bits.slice(11 - w.checksum)}</b></td></tr>)}</tbody>
          </table>
        </>
      )}
    </div>
  )
}

const TEST_PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const DeriveView: View = ({ onResult }) => {
  const [kind, setKind] = useState<f.PathName>('ethereum'), [passphrase, setPassphrase] = useState('')
  const [rows, setRows] = useState<{ path: string; address: string }[]>()
  const go = () => {
    const seed = f.seedOf(TEST_PHRASE, passphrase), p = f.PATHS[kind]
    const out = Array.from({ length: 5 }, (_, i) => ({ path: `${p.path}/${i}`, address: p.address(f.derive(seed, `${p.path}/${i}`)) }))
    setRows(out)
    onResult({ first: out[0].address })
  }
  return (
    <div className="stack">
      <Field label="Seed phrase" hint="The best-known test phrase. Whatever is sent to its addresses is gone at once."><Input mono value={TEST_PHRASE} onValue={() => {}} readOnly /></Field>
      <Field label="Passphrase" hint="Optional, and part of the seed: every passphrase leads to another wallet"><Input value={passphrase} onValue={setPassphrase} /></Field>
      <div className="row end">
        <Field label="Addresses for"><Select value={kind} onValue={(v) => setKind(v as f.PathName)} options={Object.entries(f.PATHS).map(([value, p]) => ({ value, label: p.title }))} /></Field>
        <Button kind="primary" icon="play" onClick={go}>Derive addresses</Button>
      </div>
      {rows && <table className="table"><thead><tr><th>Path</th><th>Address</th></tr></thead><tbody>{rows.map((r) => <tr key={r.path}><td className="mono">{r.path}</td><td className="mono learn-wrap">{r.address}</td></tr>)}</tbody></table>}
    </div>
  )
}

const LeakView: View = ({ onResult }) => {
  const [child, setChild] = useState('5'), [out, setOut] = useState<ReturnType<typeof f.parentKey>>()
  const { run, box } = useRun()
  const go = () => run(async () => {
    const n = Number(child)
    if (!Number.isInteger(n) || n < 0 || n > 1000) throw new Error('Choose an address from 0 to 1000.')
    const r = f.parentKey(f.seedOf(TEST_PHRASE), f.PATHS.segwit.path, n)
    setOut(r)
    onResult({ parent: r.found === r.real ? 'yes' : 'no' })
  })
  return (
    <div className="stack">
      <Field label="Address whose private key leaked"><Input mono type="number" min={0} max={1000} value={child} onValue={setChild} /></Field>
      <div><Button kind="primary" icon="play" onClick={go}>Climb to the parent</Button></div>
      {box}
      {out && <KV rows={[
        ['Extended public key, public', <Wrap>{out.watching}</Wrap>], ['Private key that leaked', <Wrap>{out.leaked}</Wrap>], ['Parent key calculated', <Wrap>{out.found}</Wrap>],
        ['Is it the real one?', verdict(out.found === out.real, 'Yes: every address below it is lost', 'No')],
      ]} />}
    </div>
  )
}

const lines = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean)
const MerkleView: View = ({ values, onResult }) => {
  const [scheme, setScheme] = useState<f.SchemeName>(values.scheme === 'bitcoin' ? 'bitcoin' : 'sorted')
  const [text, setText] = useState(values.leaves ?? 'Alice 10\nBob 20\nCarol 30\nDave 40'), [chosen, setChosen] = useState(0), [claim, setClaim] = useState<string>()
  const [out, setOut] = useState<{ leaves: string[]; levels: Hex[][]; scheme: f.SchemeName }>(), [cast, setCast] = useState<boolean>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    const leaves = lines(text)
    if (!leaves.length || leaves.length > 16) throw new Error('Enter 1 to 16 leaves, one per line.')
    const levels = f.merkle(leaves, scheme), leaf = Math.min(chosen, leaves.length - 1)
    setOut({ leaves, levels, scheme })
    setChosen(leaf)
    setClaim(undefined)
    setCast(undefined)
    onResult({ proof: String(f.proofOf(levels, leaf, scheme).length), root: levels.at(-1)![0] })
  })
  const form = (
    <>
      <Field label="Leaves, one per line"><Area rows={4} value={text} onValue={setText} /></Field>
      <div className="row end">
        <Field label="Tree"><Select value={scheme} onValue={(v) => setScheme(v as f.SchemeName)} options={Object.entries(f.SCHEMES).map(([value, s]) => ({ value, label: s.title }))} /></Field>
        <Button kind="primary" icon="play" disabled={busy} onClick={go}>Build the tree</Button>
      </div>
    </>
  )
  if (!out) return <div className="stack">{form}{box}</div>
  const { leaves, levels } = out, root = levels.at(-1)![0], proof = f.proofOf(levels, chosen, out.scheme), said = claim ?? leaves[chosen]
  const inProof = new Set(proof.map((p) => `${p.level}/${p.index}`))
  // The top two hashes, in the order they were joined, give the root in Foundry as well.
  const compare = () => run(async () => {
    const [a, b] = levels.at(-2)!, [x, y] = BigInt(a) < BigInt(b) ? [a, b] : [b, a], r = await tool('cast', ['keccak', `${x}${y.slice(2)}`])
    if (r.code) throw new Error(r.stderr.trim())
    setCast(r.stdout.trim() === root)
  })
  return (
    <div className="stack">
      {form}
      {box}
      <div className="learn-tree" role="group" aria-label="Tree">
        {levels.map((row, level) => (
          <div key={level}>
            {row.map((h, i) => {
              const look = cx(inProof.has(`${level}/${i}`) ? 'proof' : chosen >> level === i && 'path'), style = { flexGrow: Math.min(leaves.length, (i + 1) << level) - (i << level) }
              return level ? <span key={i} className={look} style={style} title={h}>{levels.length - 1 === level ? `Root ${short(h)}` : short(h)}</span>
                : <button key={i} type="button" className={look} style={style} title={`${leaves[i]}\n${h}`} aria-pressed={i === chosen} onClick={() => { setChosen(i); setClaim(undefined) }}>{leaves[i]}</button>
            })}
          </div>
        )).reverse()}
      </div>
      <p className="muted"><b className="learn-path">The way</b> from the chosen leaf to the root, and <b className="learn-proof">the hashes</b> needed on it. Those are the proof.</p>
      <KV rows={[['Root', <Wrap>{root}</Wrap>], [`Proof for ${leaves[chosen]}`, proof.length ? <div>{proof.map((p, i) => <div key={i}><Wrap>{p.hash}</Wrap></div>)}</div> : 'Nothing: the leaf is the root']]} />
      <Field label="Claimed leaf" hint="Change it: the same proof no longer leads to the root"><Input mono value={said} onValue={setClaim} /></Field>
      <div className="row">{verdict(f.follow(said, proof, out.scheme) === root, 'Leads to the root', 'Does not lead to the root')}
        {out.scheme === 'sorted' && leaves.length > 1 && <Button small disabled={busy} onClick={compare}>Check the root with cast</Button>}
        {cast !== undefined && <Badge tone={cast ? 'good' : 'critical'}>{cast ? 'cast keccak gives the same root' : 'cast gives another root'}</Badge>}</div>
    </div>
  )
}

const TwinView: View = ({ onResult }) => {
  const [a, setA] = useState('tx 1\ntx 2\ntx 3'), [b, setB] = useState('tx 1\ntx 2\ntx 3\ntx 3'), [out, setOut] = useState<{ scheme: f.SchemeName; a: Hex; b: Hex }[]>()
  const { run, box } = useRun()
  const go = () => run(async () => {
    const root = (t: string, s: f.SchemeName) => f.merkle(lines(t), s).at(-1)![0]
    const rows = (Object.keys(f.SCHEMES) as f.SchemeName[]).map((scheme) => ({ scheme, a: root(a, scheme), b: root(b, scheme) }))
    setOut(rows)
    onResult({ same: rows[0].a === rows[0].b ? 'yes' : 'no' })
  })
  return (
    <div className="stack">
      <Field label="First list"><Area rows={4} value={a} onValue={setA} /></Field>
      <Field label="Second list"><Area rows={4} value={b} onValue={setB} /></Field>
      <div><Button kind="primary" icon="play" onClick={go}>Compare the roots</Button></div>
      {box}
      {out && <table className="table"><thead><tr><th>Tree</th><th>First root</th><th>Second root</th><th /></tr></thead><tbody>{out.map((r) => <tr key={r.scheme}><td>{f.SCHEMES[r.scheme].title}</td><td className="mono">{short(r.a)}</td><td className="mono">{short(r.b)}</td><td>{verdict(r.a !== r.b, 'Different', 'The same')}</td></tr>)}</tbody></table>}
    </div>
  )
}

const GENESIS = '0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c'
const HeaderView: View = ({ onResult }) => {
  const [raw, setRaw] = useState(GENESIS), [h, setH] = useState<f.Header>()
  const { run, box } = useRun()
  const go = () => run(async () => {
    setH(undefined)
    const hex = raw.replace(/\s|^0x/g, '')
    if (!/^([0-9a-f]{2})*$/i.test(hex)) throw new Error('This is not hexadecimal.')
    const read = f.header(`0x${hex}`)
    setH(read)
    onResult({ zeros: String(f.zeroBits(read.hash)), valid: read.valid ? 'yes' : 'no' })
  })
  return (
    <div className="stack">
      <Field label="Block header, 80 bytes" hint="The first Bitcoin block. Change any digit and read it again."><Area rows={3} value={raw} onValue={setRaw} /></Field>
      <div><Button kind="primary" icon="play" onClick={go}>Read and hash it</Button></div>
      {box}
      {h && <KV rows={[
        ['Version', h.version], ['Previous block', <Wrap>{h.previous}</Wrap>], ['Merkle root of its transactions', <Wrap>{h.root}</Wrap>], ['Time', `${new Date(h.time * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`],
        ['Nonce', int(h.nonce)], ['Target', <Wrap>{h.target}</Wrap>], ['Hash', <Wrap>{h.hash}</Wrap>], ['Work', verdict(h.valid, 'The hash is not above the target', 'The hash is above the target')],
      ]} />}
    </div>
  )
}

const ZEROS = 12
const ChainView: View = ({ onResult }) => {
  const [blocks, setBlocks] = useState<f.Block[]>(['first block', 'Alice pays Bob 1', 'Bob pays Carol 1', 'Carol pays Dave 1'].map((data) => ({ data, nonce: 0 })))
  const [mined, setMined] = useState(false), [note, setNote] = useState('')
  const { busy, run, box } = useRun(), gone = useGone()
  const chain = f.link(blocks, ZEROS), broken = chain.filter((b) => !b.work).length
  const go = () => run(async () => {
    const next = blocks.map((b) => ({ ...b }))
    let again = 0, tries = 0
    for (let i = 0; i < next.length; i++) {
      const b = f.link(next, ZEROS)[i]
      if (b.work) continue
      const found = await mine(f.blockText(i, b.previous, b.data), ZEROS, () => gone.current)
      if (!found) return
      next[i].nonce = found.nonce
      again++
      tries += found.nonce + 1
      setBlocks(next.map((x) => ({ ...x })))
    }
    setNote(`${again} mined with ${int(tries)} tries`)
    if (mined) onResult({ again: String(again) })
    setMined(true)
  })
  return (
    <div className="stack">
      <Note>A model with text for transactions and {ZEROS} zero bits of work. The hashes and the search are real.</Note>
      {chain.map((b, i) => (
        <div key={i} className="learn-block">
          <div className="row"><b>Block {i}</b>{mined && verdict(b.work, 'Linked, with work', 'Work is missing')}</div>
          <Field label={`Content of block ${i}`}><Input value={b.data} disabled={busy} onValue={(data) => setBlocks(blocks.map((x, j) => (j === i ? { ...x, data } : x)))} /></Field>
          <div className="mono muted learn-wrap">previous {short(b.previous)} · nonce {b.nonce} · hash {short(b.hash)}</div>
        </div>
      ))}
      <div className="row"><Button kind="primary" icon="play" disabled={busy || !broken} onClick={go}>{mined ? 'Mine again what is broken' : 'Mine the chain'}</Button><span className="muted" role="status">{busy ? 'Mining…' : note}</span></div>
      {box}
    </div>
  )
}

const VIEWS: Record<FoundationView, View> = {
  hash: HashView, search: SearchView, keys: KeysView, signature: SignatureView, nonce: NonceView, seed: SeedView, derive: DeriveView, leak: LeakView, merkle: MerkleView, twins: TwinView, header: HeaderView, chain: ChainView,
}
export function Foundation({ widget, onResult }: WidgetProps<'foundation'>) {
  const V = VIEWS[widget.view]
  return <V values={widget.values ?? {}} onResult={onResult} />
}
