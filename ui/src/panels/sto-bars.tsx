import { cx } from '../components/ui'
import type { Hex } from 'viem'
import { bySlot, decoded, rawOf, shortSlot, slotHex, type Cell } from './sto-model'

export type Words = Record<string, Hex>
export const cellKey = (c: Cell) => `${c.slot}:${c.offset}:${c.label}`

/** Each slot as a 32-byte bar: byte 31 on the left, byte 0 on the right, like the hex word. */
export function SlotBars({ cells, words, previous, selected, onSelect, name }: {
  cells: Cell[]; words?: Words; previous?: Words; selected?: Cell; onSelect: (c: Cell) => void; name: (a: string) => string | undefined
}) {
  return (
    <div className="sto-slots">
      {bySlot(cells).map(([slot, vars]) => {
        const key = slotHex(slot)
        const word = words?.[key]
        const before = previous?.[key]
        const changed = (c: Cell) => !!word && !!before && rawOf(word, c) !== rawOf(before, c)
        return (
          <div key={slot.toString()} className="sto-slot">
            <span className="sto-no" title={key}>{shortSlot(slot)}</span>
            <div className="sto-body">
              <div className="sto-bar">
                {vars.map((c) => (
                  <button key={cellKey(c)} type="button" className={cx('sto-seg', selected && cellKey(selected) === cellKey(c) && 'on', changed(c) && 'changed')}
                    style={{ right: `${(c.offset / 32) * 100}%`, width: `${(c.bytes / 32) * 100}%` }} onClick={() => onSelect(c)}
                    title={`${c.label}: ${c.type.label}, bytes ${c.offset}–${c.offset + c.bytes - 1}`} aria-label={`${c.label}, slot ${shortSlot(slot)}`}>
                    {c.label}
                  </button>
                ))}
              </div>
              <div className="sto-values">
                {[...vars].reverse().map((c) => (
                  <button key={cellKey(c)} type="button" className={cx(changed(c) && 'changed')} onClick={() => onSelect(c)}>
                    <span className="muted">{c.label}</span>
                    <code>{word ? (c.type.encoding === 'mapping' ? 'mapping' : decoded(word, c, name)) : c.type.label}</code>
                    {changed(c) && <span className="sto-flag">changed</span>}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
