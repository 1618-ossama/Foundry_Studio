import { useEffect, useState } from 'react'
import { hexToString, keccak256, type Hex } from 'viem'
import { Button, ErrorBox, Field, Input, Select } from '../components/ui'
import { errText, int } from '../lib/format'
import type { StorageLayout } from '../types'
import { SlotBars, type Words } from './sto-bars'
import { bySlot, flatten, item, lookup, shortSlot, slotHex, type Cell, type Hop } from './sto-model'

interface Shared { layout: StorageLayout; words?: Words; previous?: Words; selected?: Cell; onSelect: (c: Cell) => void; name: (a: string) => string | undefined }
/** Reads slots of the inspected account at the inspected block; undefined when nothing is deployed. */
export type Reader = ((slots: bigint[]) => Promise<Words>) | undefined

/** Values of `cells`, re-read whenever the reader changes (new head, block or account). */
export function useWords(read: Reader, cells: Cell[]) {
  const [state, setState] = useState<{ words?: Words; previous?: Words; error?: string; of: string }>({ of: '' })
  const of = bySlot(cells).map(([s]) => s).join()
  useEffect(() => {
    if (!read || !of) return setState({ of })
    let live = true
    read(of.split(',').map(BigInt)).then(
      (words) => live && setState((s) => {
        const moved = s.of === of && s.words && JSON.stringify(s.words) !== JSON.stringify(words)
        return { of, words, previous: moved ? s.words : s.of === of ? s.previous : undefined }
      }),
      (e) => live && setState({ of, error: errText(e) }),
    )
    return () => void (live = false)
  }, [read, of])
  return state.of === of ? state : { of }
}

export function MappingLookup({ read, ...shared }: Shared & { read: Reader }) {
  const { layout } = shared
  const maps = layout.storage.filter((v) => layout.types![v.type].encoding === 'mapping')
  const [chosen, setChosen] = useState(maps[0]?.label)
  const [keys, setKeys] = useState<string[]>([])
  const [result, setResult] = useState<{ hops: Hop[]; cells: Cell[]; label: string }>()
  const [error, setError] = useState<string>()
  const v = maps.find((m) => m.label === chosen) ?? maps[0]
  const words = useWords(read, result?.cells ?? [])
  if (!v) return null
  const keyTypes: string[] = []
  for (let t = layout.types![v.type]; t.encoding === 'mapping'; t = layout.types![t.value!]) keyTypes.push(layout.types![t.key!].label)

  const submit = () => {
    try {
      const { hops, valueType } = lookup(layout, v.type, BigInt(v.slot), keys)
      const label = `${v.label}${hops.map((h) => `[${h.key.length > 12 ? `${h.key.slice(0, 6)}…${h.key.slice(-4)}` : h.key}]`).join('')}`
      const how = hops.map((h, i) => {
        const at = i ? 'previous hash' : `slot ${v.slot}`
        return h.keyType === 'string' || h.keyType === 'bytes' ? `keccak256(bytes of key ${i + 1} . ${at})` : `keccak256(abi.encode(key ${i + 1}, ${at}))`
      }).join(' then ')
      setResult({ hops, label, cells: flatten(layout, valueType, hops[hops.length - 1].slot, 0, label, how) })
      setError(undefined)
    } catch (e) {
      setResult(undefined)
      setError(errText(e))
    }
  }
  return (
    <section className="section">
      <header><h3>Mapping lookup</h3></header>
      <form className="row end sto-lookup" onSubmit={(e) => { e.preventDefault(); submit() }}>
        {maps.length > 1 && <Field label="Mapping"><Select value={v.label} onValue={(x) => { setChosen(x); setKeys([]); setResult(undefined) }} options={maps.map((m) => m.label)} /></Field>}
        {keyTypes.map((t, i) => (
          <Field key={`${v.label}${i}`} label={`${v.label} key${keyTypes.length > 1 ? ` ${i + 1}` : ''} (${t})`}>
            <Input mono value={keys[i] ?? ''} onValue={(x) => setKeys(Object.assign([...keys], { [i]: x }))} />
          </Field>
        ))}
        <Button onClick={submit}>Look up</Button>
      </form>
      {error && <ErrorBox error={error} />}
      {result && (
        <>
          <ol className="sto-hops">
            {result.hops.map((h, i) => (
              <li key={i}>
                <span className="muted">keccak256 of the {h.keyType} key{h.keyType === 'string' || h.keyType === 'bytes' ? "'s bytes, unpadded" : ''}, then {i ? 'the previous hash' : `slot ${v.slot}`}</span>
                <code>{h.preimage}</code>
                <code>= {slotHex(h.slot)}</code>
              </li>
            ))}
          </ol>
          {result.cells.some((c) => c.type.encoding !== 'mapping') && <SlotBars {...shared} cells={result.cells} words={words.words} previous={words.previous} />}
          {words.error && <ErrorBox error={words.error} />}
          {result.cells.map((c) => {
            const word = c.type.encoding === 'bytes' ? words.words?.[slotHex(c.slot)] : undefined
            return word && BigInt(word) & 1n ? <LongBytes key={c.label} read={read} label={c.label} slot={c.slot} word={word} text={c.type.label === 'string'} /> : null
          })}
        </>
      )}
    </section>
  )
}

export function ArrayItems({ read, label, typeId, slot, length, ...shared }: Shared & { read: Reader; label: string; typeId: string; slot: bigint; length: bigint }) {
  const [limit, setLimit] = useState(8)
  const shown = Number(length < BigInt(limit) ? length : BigInt(limit))
  const cells = Array.from({ length: shown }, (_, i) => item(shared.layout, typeId, slot, i, label)).flat()
  const { words, previous, error } = useWords(read, cells)
  return (
    <section className="section">
      <header><h3>{label}: {int(length)} item{length === 1n ? '' : 's'}</h3></header>
      <p className="muted">The length is in slot {shortSlot(slot)}; items start at keccak256({slot.toString()}) = <code className="mono sto-wrap">{keccak256(slotHex(slot))}</code></p>
      <SlotBars {...shared} cells={cells} words={words} previous={previous} />
      {error && <ErrorBox error={error} />}
      {BigInt(shown) < length && <div className="row"><Button small onClick={() => setLimit(limit + 32)}>Show more</Button><span className="muted">{shown} of {int(length)}</span></div>}
    </section>
  )
}

export function LongBytes({ read, label, slot, word, text }: { read: Reader; label: string; slot: bigint; word: Hex; text: boolean }) {
  const length = Number((BigInt(word) - 1n) / 2n)
  const base = BigInt(keccak256(slotHex(slot)))
  const slots = Array.from({ length: Math.min(32, Math.ceil(length / 32)) }, (_, i) => base + BigInt(i))
  const cells = slots.map((s) => ({ slot: s }) as Cell)
  const { words, error } = useWords(read, cells)
  const data = words && (`0x${slots.map((s) => words[slotHex(s)].slice(2)).join('').slice(0, length * 2)}` as Hex)
  return (
    <section className="section">
      <header><h3>{label}: {int(length)} bytes, stored out of line</h3></header>
      <p className="muted">Slot {shortSlot(slot)} holds length × 2 + 1. The data starts at keccak256({shortSlot(slot)}).</p>
      {data && <div className="output">{text ? JSON.stringify(hexToString(data)) : data}{length > 1024 && ' (first 1,024 bytes)'}</div>}
      {words && (
        <table className="table sto-raw">
          <thead><tr><th>Slot</th><th>Raw word</th></tr></thead>
          <tbody>{slots.map((s) => <tr key={s.toString()}><td className="mono" title={slotHex(s)}>{shortSlot(s)}</td><td className="mono">{words[slotHex(s)]}</td></tr>)}</tbody>
        </table>
      )}
      {error && <ErrorBox error={error} />}
    </section>
  )
}
