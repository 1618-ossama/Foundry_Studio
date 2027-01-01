import { useEffect, useMemo, useRef } from 'react'
import { cx } from './ui'

const KW = /(\/\/.*$|\/\*.*?\*\/|"[^"]*")|\b(contract|interface|library|function|modifier|event|error|struct|enum|mapping|returns?|public|private|external|internal|view|pure|payable|immutable|constant|memory|storage|calldata|if|else|for|while|require|revert|emit|new|import|pragma|solidity|is|using|unchecked|assembly|indexed|virtual|override|constructor|receive|fallback|this|msg|block|tx|abi|vm)\b|\b(u?int\d*|address|bool|bytes\d*|string)\b|\b(0x[0-9a-fA-F]+|\d[\d_]*(?:e\d+)?|true|false|ether|gwei)\b/g

/** Read-only Solidity with line numbers, an optional active range and per-line gutter content. */
export function Code({ source, active, gutter, onLine, onNumber, lineClass, lineTitle }: { source: string; active?: { start: number; end: number }; gutter?: (line: number) => string | undefined; onLine?: (line: number) => void; /** For breakpoints; `held` with Ctrl. */ onNumber?: (line: number, held: boolean) => void; lineClass?: (line: number) => string | undefined; lineTitle?: (line: number) => string | undefined }) {
  const ref = useRef<HTMLDivElement>(null)
  const lines = useMemo(() => source.split('\n').map(highlight), [source])
  useEffect(() => {
    const box = ref.current!
    const show = () => {
      const row = box.querySelector<HTMLElement>('.active')
      // Scroll the box itself; scrollIntoView would also move ancestor panels.
      if (row && (row.offsetTop < box.scrollTop + 20 || row.offsetTop > box.scrollTop + box.clientHeight - 40)) box.scrollTop = row.offsetTop - box.clientHeight / 3
    }
    show()
    const o = new ResizeObserver(show)
    o.observe(box)
    return () => o.disconnect()
  }, [active?.start, source])
  return (
    <div className="code" ref={ref}>
      {lines.map((l, i) => {
        const n = i + 1
        return (
          <div key={n} className={cx('code-line', active && n >= active.start && n <= active.end && 'active', lineClass?.(n))} title={lineTitle?.(n)} onClick={() => onLine?.(n)}>
            {gutter && <span className="code-gutter">{gutter(n) ?? ''}</span>}{onNumber
              ? <button type="button" className="code-no" tabIndex={-1} aria-label={`Breakpoint at line ${n}`} title="Set or remove a breakpoint. With Ctrl: run to this line" onClick={(e) => { e.stopPropagation(); onNumber(n, e.ctrlKey || e.metaKey) }}>{n}</button>
              : <span className="code-no">{n}</span>}<span className="code-text">{l}</span>
          </div>
        )
      })}
    </div>
  )
}
export function highlight(l: string) {
  const out = []
  let last = 0
  for (const m of l.matchAll(KW)) {
    if (m.index > last) out.push(l.slice(last, m.index))
    out.push(<span key={m.index} className={m[1] ? 'tk-c' : m[2] ? 'tk-k' : m[3] ? 'tk-t' : 'tk-n'}>{m[0]}</span>)
    last = m.index + m[0].length
  }
  out.push(l.slice(last))
  return out
}
