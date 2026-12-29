import { useEffect, useMemo, useState } from 'react'
import type { Hex } from 'viem'
import { Badge, Empty, Hash } from '../components/ui'
import { nameOf } from '../lib/names'
import { identify } from '../lib/chain'
import { eth, short } from '../lib/format'
import { pad32 } from '../lib/evm'
import { fixedSlot, layoutsOf, showAddress, together } from '../lib/proxy'
import { arraySlot, extract, formatStored, labelSlot, mappingSlot } from '../lib/storage'
import { useStore } from '../store'
import type { Contract, StorageLayout, StorageType } from '../types'
import { framesOf, type TxData } from './tx-data'
import { changedSlots } from './tx-lifecycle'
import { TraceMissing } from './tx-views'

interface Resolved { label: string; format: (word: Hex) => string }

const value = (t: StorageType, offset = 0) => (word: Hex) => {
  const bytes = Number(t.numberOfBytes)
  return formatStored(bytes < 32 ? extract(word, offset, bytes) : pad32(word), t)
}

/** Names a slot: a declared variable, an early array element, or a mapping entry (up to two keys deep) for a known address. */
export function resolveSlot(slot: Hex, layout: StorageLayout, keys: Hex[], name: (a: Hex) => string): Resolved | undefined {
  const types = layout.types ?? {}
  const n = BigInt(slot)
  const declared = labelSlot(slot, layout)
  if (declared) {
    const vars = layout.storage.filter((v) => BigInt(v.slot) === n)
    return { label: declared, format: (w) => vars.map((v) => `${vars.length > 1 ? `${v.label} = ` : ''}${value(types[v.type], v.offset)(w)}`).join(', ') }
  }
  /** `base` holds the start of a value of type `t`; match `n` against it or its struct members. */
  const within = (base: bigint, t: StorageType, label: string): Resolved | undefined => {
    if (t.members) {
      const m = t.members.filter((v) => base + BigInt(v.slot) === n)
      return m.length ? { label: `${label}.${m.map((v) => v.label).join(', ')}`, format: (w) => m.map((v) => value(types[v.type], v.offset)(w)).join(', ') } : undefined
    }
    return base === n ? { label, format: value(t) } : undefined
  }
  const fits = (keyType?: string) => /^t_(address|contract)/.test(keyType ?? '')
  for (const v of layout.storage) {
    const t = types[v.type]
    if (t.encoding === 'mapping' && fits(t.key)) {
      const inner = types[t.value!]
      for (const k of keys) {
        const base = BigInt(mappingSlot(k, 'address', BigInt(v.slot)))
        const label = `${v.label}[${name(k)}]`
        if (inner.encoding !== 'mapping') {
          const hit = within(base, inner, label)
          if (hit) return hit
        } else if (fits(inner.key)) {
          for (const k2 of keys) {
            const hit = within(BigInt(mappingSlot(k2, 'address', base)), types[inner.value!], `${label}[${name(k2)}]`)
            if (hit) return hit
          }
        }
      }
    }
    if (t.encoding === 'dynamic_array') {
      const item = types[t.base!]
      for (let i = 0; i < 64; i++) {
        const at = arraySlot(BigInt(v.slot), BigInt(i), Number(item.numberOfBytes))
        if (at.slot === n) return { label: `${v.label}[${i}]`, format: value(item, at.offset) }
      }
    }
  }
}

/** The same by all layouts that apply to the account, and for slots that mean the same everywhere. */
function nameSlot(slot: Hex, layouts: StorageLayout[], keys: Hex[], name: (a: Hex) => string): Resolved | undefined {
  const all = layouts.map((l) => resolveSlot(slot, l, keys, name)).filter((r) => !!r)
  if (all.length) return { label: together(all.map((r) => r.label))!, format: (w) => together(all.map((r) => r.format(w)))! }
  const fixed = fixedSlot(slot)
  return fixed ? { label: fixed, format: (w) => showAddress(w, name) } : undefined
}

export function StateChanges({ data }: { data: TxData }) {
  const { diff, tx, receipt, block, root } = data
  const labels = useStore((s) => s.labels)
  const accounts = useStore((s) => s.accounts)
  const addresses = (diff ? [...new Set([...Object.keys(diff.pre), ...Object.keys(diff.post)])] : []) as Hex[]
  // Code that ran on another account's storage; `from` is that account.
  const worked = useMemo(() => (root ? framesOf(root).filter((f) => /^(DELEGATECALL|CALLCODE)$/.test(f.type)).map((f) => ({ storage: f.from, code: f.to })) : []), [root])
  const [contracts, setContracts] = useState<Record<string, Contract | undefined>>({})
  useEffect(() => {
    let stale = false
    void Promise.all([...new Set([...addresses, ...worked.flatMap((w) => w.code ?? [])])].map(async (a) => [a.toLowerCase(), await identify(a).catch(() => undefined)] as const))
      .then((all) => !stale && setContracts(Object.fromEntries(all)))
    return () => {
      stale = true
    }
  }, [diff, worked])
  if (!receipt) return <Empty title="Not mined yet">State changes appear once the transaction is in a block.</Empty>
  if (!diff) return <div className="pad"><TraceMissing error={data.traceError} /></div>

  // Anything address-shaped that the transaction mentions is a possible mapping key.
  const words = [tx.input.slice(10), ...receipt.logs.flatMap((l) => l.topics.slice(1))].join('').replaceAll('0x', '')
  const mentioned = [...words.matchAll(/0{24}([0-9a-f]{40})/gi)].map((m) => `0x${m[1]}`)
  const keys = [...new Set([tx.from, ...addresses, ...accounts, ...Object.keys(labels), ...mentioned].map((a) => a.toLowerCase()))] as Hex[]
  const name = (a: Hex) => nameOf(labels, a) ?? short(a)

  return (
    <div className="pad">
      {!addresses.length && <p className="muted">Nothing changed.</p>}
      {addresses.map((a) => {
        const pre = diff.pre[a] ?? {}
        const post = diff.post[a] ?? {}
        const before = BigInt(pre.balance ?? 0)
        const after = post.balance === undefined ? before : BigInt(post.balance)
        const nonce = [pre.nonce ?? 0, post.nonce ?? pre.nonce ?? 0]
        const layouts = layoutsOf(a, worked, (x) => contracts[x.toLowerCase()])
        const slots = changedSlots(diff, a)
        return (
          <section key={a} className="section">
            <header className="row">
              <span className="row">
                <Hash value={a} />
                {block?.miner.toLowerCase() === a.toLowerCase() && <Badge>Block producer</Badge>}
                {post.code && !pre.code && <Badge tone="info">Code deployed</Badge>}
              </span>
            </header>
            <div className="tx-scroll">
              <table className="table tx-state">
                <thead><tr><th>Field</th><th>Before</th><th>After</th><th>Change</th></tr></thead>
                <tbody>
                  {before !== after && <tr><td>Balance</td><td>{eth(before, 6)}</td><td>{eth(after, 6)}</td><td className={after > before ? 'good' : 'bad'}>{after > before ? '+' : '−'}{eth(after > before ? after - before : before - after, 6)}</td></tr>}
                  {nonce[0] !== nonce[1] && <tr><td>Nonce</td><td>{nonce[0]}</td><td>{nonce[1]}</td><td>+{nonce[1] - nonce[0]}</td></tr>}
                  {slots.map((s) => {
                    const r = nameSlot(s, layouts, keys, name)
                    const words = [pre.storage?.[s] ?? '0x0', post.storage?.[s] ?? '0x0'] as Hex[]
                    const [was, is] = words.map((w) => (r ? r.format(w) : short(pad32(w), 8)))
                    const delta = r && /^-?\d+$/.test(was) && /^-?\d+$/.test(is) ? BigInt(is) - BigInt(was) : undefined
                    return (
                      <tr key={s}>
                        <td title={`Slot ${s}`}><span className="mono">{r?.label ?? `slot ${BigInt(s) < 1000n ? BigInt(s) : short(s, 6)}`}</span></td>
                        <td className="mono" title={pad32(words[0])}>{was}</td>
                        <td className="mono" title={pad32(words[1])}>{is}</td>
                        <td className={delta === undefined ? '' : delta > 0n ? 'mono good' : 'mono bad'}>{delta !== undefined && `${delta > 0n ? '+' : ''}${delta}`}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )
      })}
    </div>
  )
}
