import { useEffect, useMemo, useRef, useState } from 'react'
import { decodeFunctionData, encodeFunctionData, parseAbiItem, toFunctionSelector, toHex, type AbiFunction, type Hex } from 'viem'
import { call } from '../backend'
import { BarChart } from '../components/charts'
import { Graph } from '../components/Graph'
import { AccountSelect, Badge, Button, Field, Hash, Input, KV, Note, Stat, Stats } from '../components/ui'
import { formatValue, parseAmount, parseArg } from '../lib/abi'
import { deploy, read, receiptOf, rpc, write } from '../lib/chain'
import { eth, int } from '../lib/format'
import { adoptProject, build, labContract, openPanel, openTx, shared, useStore, type Project } from '../store'
import type { RpcReceipt } from '../types'
import { annotate, toCast } from './learn-abi'
import { resolveRefs, tool, useRun } from './learn-common'
import type { Command, WidgetProps } from './learn-types'

export function Compare({ widget, onResult }: WidgetProps<'compare'>) {
  const [length, setLength] = useState(String(widget.length))
  const [rows, setRows] = useState<{ name: string; gas: number; total: string; n: number }[]>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    const n = Number(length)
    if (!Number.isInteger(n) || n < 0 || n > 1000) throw new Error('Array length must be a whole number from 0 to 1000')
    const values = Array.from({ length: n }, (_, i) => BigInt(i + 1))
    const out = []
    for (const name of widget.contracts) {
      const c = labContract(name) ?? shared.find(name)
      if (!c) throw new Error(`No contract named ${name}`)
      const d = await deploy(c)
      const receipt = await write(d, 'add', [values])
      out.push({ name, gas: Number(receipt.gasUsed), total: formatValue(await read(d, 'total')), n })
    }
    setRows(out)
    const best = out.reduce((a, b) => (b.gas < a.gas ? b : a))
    onResult({ cheapest: best.name, ...Object.fromEntries(out.map((r) => [r.name, String(r.gas)])) })
  })
  return (
    <div className="stack">
      <div className="row end">
        <div className="learn-narrow"><Field label="Array length"><Input mono type="number" min={0} max={1000} value={length} onValue={setLength} /></Field></div>
        <Button kind="primary" icon="play" disabled={busy} onClick={go}>{busy ? 'Measuring…' : 'Deploy and compare'}</Button>
      </div>
      {box}
      {rows && (
        <>
          <div className="muted">Gas used by add() with {rows[0].n} values</div>
          <BarChart format={int} rows={rows.map((r, i) => ({ label: r.name, sub: `total ${r.total}`, values: [{ value: r.gas, slot: i }] }))} />
        </>
      )}
    </div>
  )
}

export function AbiLab({ widget, onResult }: WidgetProps<'abi'>) {
  const [signature, setSignature] = useState(widget.signature)
  const [texts, setTexts] = useState(widget.args)
  const [cast, setCast] = useState<{ data: string; agrees: boolean; decoded: string }>()
  const { busy, run, box } = useRun()

  const encoded = useMemo(() => {
    try {
      const item = parseAbiItem(`function ${signature.trim().replace(/^function\s+/, '')}`) as AbiFunction
      const args = item.inputs.map((p, i) => parseArg(p, texts[i] ?? ''))
      const data = encodeFunctionData({ abi: [item], functionName: item.name, args })
      const words = annotate(item.inputs, `0x${data.slice(10)}`)
      const decoded = decodeFunctionData({ abi: [item], data }).args ?? []
      const canonical = `${item.name}(${item.inputs.map((p) => canonicalType(p)).join(',')})`
      return { item, args, data, words, decoded: decoded as readonly unknown[], canonical }
    } catch (e) {
      return { error: (e as Error).message.split('\n')[0] }
    }
  }, [signature, texts])
  const inputs = 'item' in encoded ? encoded.item!.inputs : undefined

  const data = 'data' in encoded ? encoded.data : undefined
  useEffect(() => {
    setCast(undefined)
    if (!('item' in encoded) || !encoded.data) return
    onResult({
      selector: toFunctionSelector(encoded.item!),
      words: String(encoded.words!.length),
      ...Object.fromEntries(encoded.words!.filter((w) => w.kind === 'offset').map((w) => [`offset:${w.note.split(':')[0]}`, String(BigInt(`0x${w.hex}`))])),
    })
    // Results follow the encoding only; the parent's callback identity is irrelevant.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])

  const verify = () => run(async () => {
    if (!('item' in encoded) || !encoded.data) return
    const { canonical, item, args } = encoded
    const enc = await tool('cast', ['calldata', canonical!, ...item!.inputs.map((p, i) => toCast(p, args![i]))])
    if (enc.code) throw new Error(enc.stderr.trim())
    const dec = await tool('cast', ['decode-calldata', canonical!, encoded.data!])
    if (dec.code) throw new Error(dec.stderr.trim())
    setCast({ data: enc.stdout.trim(), agrees: enc.stdout.trim().toLowerCase() === encoded.data!.toLowerCase(), decoded: dec.stdout.trim() })
  })

  return (
    <div className="stack">
      <Field label="Function signature"><Input mono value={signature} onValue={setSignature} /></Field>
      {inputs?.map((p, i) => (
        <Field key={i} label={`${p.name || `arg${i}`} (${p.type})`}>
          <Input mono value={texts[i] ?? ''} onValue={(v) => setTexts(inputs.map((_, j) => (j === i ? v : texts[j] ?? '')))} />
        </Field>
      ))}
      {'error' in encoded && <Note tone="warning">{encoded.error}</Note>}
      {'error' in encoded && !inputs && <SignatureArgs signature={signature} texts={texts} setTexts={setTexts} />}
      {'data' in encoded && encoded.data && (
        <>
          <table className="table learn-words-table">
            <thead><tr><th>Byte</th><th>Word</th><th>Meaning</th></tr></thead>
            <tbody>
              <tr><td className="mono muted">sel</td><td className="mono learn-wrap">{encoded.data.slice(2, 10)}</td><td>selector of {encoded.canonical}</td></tr>
              {encoded.words!.map((w) => <tr key={w.offset} className={`learn-w-${w.kind}`}><td className="mono muted">{w.offset}</td><td className="mono learn-wrap">{w.hex}</td><td>{w.note}</td></tr>)}
            </tbody>
          </table>
          <KV rows={[
            ['Calldata', <code className="learn-wrap">{encoded.data}</code>],
            ['Decoded back', <div>{encoded.item!.inputs.map((p, i) => <div key={i} className="mono learn-wrap">{p.name || `arg${i}`}: {formatValue(encoded.decoded![i])}</div>)}</div>],
          ]} />
          <div className="row"><Button kind="primary" icon="play" disabled={busy} onClick={verify}>Verify with cast</Button>
            {cast && <Badge tone={cast.agrees ? 'good' : 'critical'}>{cast.agrees ? 'cast calldata produced identical bytes' : 'cast produced different bytes'}</Badge>}</div>
          {cast && <><pre className="output">{cast.agrees ? '' : `${cast.data}\n`}{`$ cast decode-calldata "${encoded.canonical}" …\n${cast.decoded}`}</pre></>}
        </>
      )}
      {box}
    </div>
  )
}

const canonicalType = (p: { type: string; components?: readonly { type: string }[] }): string =>
  p.type.startsWith('tuple') ? `(${(p.components ?? []).map(canonicalType).join(',')})${p.type.slice(5)}` : p.type

/** Argument boxes for a signature that parses while the current texts do not. */
function SignatureArgs({ signature, texts, setTexts }: { signature: string; texts: string[]; setTexts: (t: string[]) => void }) {
  let n = 0
  try {
    n = (parseAbiItem(`function ${signature.trim()}`) as AbiFunction).inputs.length
  } catch {
    return null
  }
  return <>{Array.from({ length: n }, (_, i) => <Field key={i} label={`Argument ${i + 1}`}><Input mono value={texts[i] ?? ''} onValue={(v) => setTexts(Array.from({ length: n }, (_, j) => (j === i ? v : texts[j] ?? '')))} /></Field>)}</>
}

const quote = (a: string) => (/^[\w$.:\/\-^=]+$/.test(a) ? a : `"${a}"`)
const tokenize = (line: string) => [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3])

function CommandRow({ bin, command, disabled, onResult }: { bin: 'cast' | 'forge'; command: Command; disabled?: boolean; onResult: (stdout: string, code: number) => void }) {
  const [line, setLine] = useState(() => command.args.map(quote).join(' '))
  const [out, setOut] = useState<{ ran: string; code: number; text: string }>()
  const { busy, run, box } = useRun()
  const go = () => run(async () => {
    setOut(undefined)
    const args = tokenize(line).map((a) => resolveRefs(a))
    const r = await tool(bin, args)
    setOut({ ran: `${bin} ${args.map(quote).join(' ')}`, code: r.code, text: [r.stdout, r.code ? r.stderr : ''].join('').trim() })
    onResult(r.stdout.trim(), r.code)
  })
  return (
    <div className="stack">
      <div className="row end">
        <Field label={`${command.title}: ${bin} arguments`}><Input mono value={line} onValue={setLine} onKeyDown={(e) => e.key === 'Enter' && !disabled && void go()} /></Field>
        <Button kind="primary" icon="play" disabled={busy || disabled} onClick={go}>{busy ? 'Running…' : command.title}</Button>
      </div>
      {box}
      {out && (
        <>
          <Badge tone={out.code ? 'critical' : 'good'}>{out.code ? `Exit code ${out.code}` : 'Exit code 0'}</Badge>
          <pre className="output learn-output">{`$ ${out.ran}\n${out.text || '(no output)'}`}</pre>
        </>
      )}
    </div>
  )
}

export function CastLab({ widget, onResult }: WidgetProps<'cast'>) {
  return <div className="stack">{widget.commands.map((c, i) => <CommandRow key={i} bin="cast" command={c} onResult={(stdout, code) => !code && onResult({ stdout })} />)}</div>
}

export function ForgeLab({ widget, onResult }: WidgetProps<'forge'>) {
  const project = useStore((s) => s.project)
  const fsVersion = useStore((s) => s.fsVersion)
  const [has, setHas] = useState<boolean>()
  const { busy, run, box } = useRun()
  useEffect(() => {
    let stale = false
    setHas(undefined)
    if (project) void call('project.read', { path: widget.requires }).then(() => !stale && setHas(true), () => !stale && setHas(false))
    return () => void (stale = true)
  }, [project, widget.requires, fsVersion])

  const open = () => run(async () => {
    const samples = await call<{ id: string }[]>('project.samples')
    if (!samples.some((s) => s.id === widget.sample)) throw new Error(`There is no built-in sample called ${widget.sample}.`)
    const { data_dir } = await call<{ data_dir: string }>('toolchain.status')
    const parent = `${data_dir}/learn`
    const name = `${widget.sample}-lesson`
    // Reuse the copy from last time, so edits made there survive.
    const p = await call<Project>('project.open', { path: `${parent}/${name}` }).catch(() => call<Project>('project.create', { sample: widget.sample, parent, name }))
    await adoptProject(p)
    await build()
  })

  return (
    <div className="stack">
      {!project || has === false ? (
        <Note>
          {project ? `The open project ${project.name} has no ${widget.requires}.` : 'No project is open.'} These commands need the {widget.sample} sample.
          <div className="row learn-gap"><Button kind="primary" icon="folderOpen" disabled={busy} onClick={open}>{busy ? 'Preparing…' : `Open a ${widget.sample} lesson project`}</Button></div>
        </Note>
      ) : <div className="muted">Runs in <span className="mono">{project.root}</span></div>}
      {box}
      {widget.commands.map((c, i) => <CommandRow key={i} bin="forge" command={c} disabled={!project || !has} onResult={(stdout, code) => onResult({ stdout, status: code ? 'fail' : 'pass' })} />)}
      <div><Button icon="beaker" disabled={!project} onClick={() => openPanel('tests')}>Open the Tests panel</Button></div>
    </div>
  )
}

interface Pending { hash: Hex; pool: string; pending: number; nonceLatest: number; noncePending: number }

const restore = async () => {
  await rpc('evm_mine')
  await rpc('evm_setAutomine', true)
}

export function Lifecycle({ onResult }: WidgetProps<'lifecycle'>) {
  const accounts = useStore((s) => s.accounts)
  const [from, setFrom] = useState('')
  const [amount, setAmount] = useState('1 ether')
  const [pending, setPending] = useState<Pending>()
  const [receipt, setReceipt] = useState<RpcReceipt>()
  const { busy, run, box } = useRun()
  /** True while we are the reason automine is off. */
  const held = useRef(false)
  const gone = useRef(false)
  const sender = (from || accounts[0]) as Hex

  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      if (held.current) {
        held.current = false
        void restore().catch(() => {})
      }
    }
  }, [])

  const submit = () => run(async () => {
    const value = toHex(parseAmount(amount))
    if (!(await rpc<boolean>('anvil_getAutomine'))) throw new Error('This node is not automining (interval or manual mining). Restart Anvil without a block time to run this experiment.')
    setReceipt(undefined)
    held.current = true
    try {
      await rpc('evm_setAutomine', false)
      const hash = await rpc<Hex>('eth_sendTransaction', { from: sender, to: accounts.find((a) => a !== sender), value })
      const content = await rpc<{ pending: Record<string, Record<string, unknown>> }>('txpool_content')
      const entries = Object.values(content.pending).flatMap((byNonce) => Object.values(byNonce))
      const mine = entries.find((t) => (t as { hash: string }).hash === hash)
      const [latest, next] = await Promise.all(['latest', 'pending'].map((tag) => rpc<Hex>('eth_getTransactionCount', sender, tag)))
      if (gone.current) throw new Error('cancelled')
      setPending({ hash, pool: JSON.stringify(mine, null, 2), pending: entries.length, nonceLatest: Number(latest), noncePending: Number(next) })
      onResult({ pending: String(entries.length) })
    } catch (e) {
      held.current = false
      await restore()
      throw e
    }
    if (gone.current) await restore()
  })

  const mine = () => run(async () => {
    await restore()
    held.current = false
    setReceipt(await receiptOf(pending!.hash))
  })

  const waiting = !!pending && !receipt
  const stage = receipt ? 3 : pending ? 1 : 0
  const stages = ['Signed', 'In the mempool', 'In a block', 'Receipt']
  return (
    <div className="stack">
      <div className="learn-graph short">
        <Graph
          nodes={stages.map((title, i) => ({ id: title, title, width: 130, tone: (receipt ? 'good' : i === stage && pending ? 'accent' : 'muted') as 'good' | 'accent' | 'muted' }))}
          edges={stages.slice(1).map((t, i) => ({ from: stages[i], to: t, active: waiting && i === 1 }))}
        />
      </div>
      <div className="row end">
        <AccountSelect value={sender ?? ''} onValue={setFrom} />
        <div className="learn-narrow"><Field label="Amount"><Input mono value={amount} onValue={setAmount} /></Field></div>
      </div>
      <div className="row">
        <Button kind={waiting ? undefined : 'primary'} icon="play" disabled={busy || waiting} onClick={submit}>Send with automine off</Button>
        <Button kind={waiting ? 'primary' : undefined} icon="layers" disabled={busy || !waiting} onClick={mine}>Mine a block</Button>
      </div>
      {waiting && <Note tone="warning">Automine is off until you mine. Leaving this step mines the transaction and turns it back on.</Note>}
      {box}
      {pending && (
        <>
          <Stats>
            <Stat label="Pending in pool" value={pending.pending} />
            <Stat label="Sender nonce, mined" value={pending.nonceLatest} />
            <Stat label="Sender nonce, with pool" value={pending.noncePending} />
          </Stats>
          <details open={waiting}><summary>txpool_content entry at submission</summary><pre className="output learn-output">{pending.pool}</pre></details>
        </>
      )}
      {receipt && (
        <>
          <KV rows={[
            ['Status', <Badge tone={receipt.status === '0x1' ? 'good' : 'critical'}>{receipt.status === '0x1' ? 'Success' : 'Reverted'}</Badge>],
            ['Transaction', <Hash value={receipt.transactionHash} />],
            ['Block', int(receipt.blockNumber)],
            ['Gas used', int(receipt.gasUsed)],
            ['Fee paid', eth(BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice), 8)],
            ['Automine', 'restored'],
          ]} />
          <div><Button icon="eye" onClick={() => openTx(receipt.transactionHash)}>Open transaction</Button></div>
        </>
      )}
    </div>
  )
}

export function ConsensusLink() {
  return (
    <div className="stack">
      <Note>The consensus panel is a simplified, seeded model, not a real network. It also shows a real reorganisation on Anvil.</Note>
      <div><Button kind="primary" icon="chain" onClick={() => openPanel('consensus')}>Open the consensus model</Button></div>
    </div>
  )
}

/** Widgets that talk to the chain need a node before they can mount. */
export const needsNode = (w: { kind: string; commands?: Command[]; anvil?: boolean }) =>
  !!w.anvil || ['program', 'contract', 'compare', 'lifecycle'].includes(w.kind) || (w.kind === 'cast' && w.commands!.some((c) => c.args.some((a) => /\$(rpc|account)/.test(a))))
