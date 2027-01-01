import { useEffect, useMemo, useState } from 'react'
import { call } from '../backend'
import { Code } from '../components/Code'
import { cx, Empty } from '../components/ui'
import { byteRangeToLines, originalOffset, pcToRange, type SourceRange } from '../lib/evm'
import { errText } from '../lib/format'
import type { Build } from '../lib/built'
import { get, LAB, labSource, openFile, useStore } from '../store'
import type { Contract } from '../types'
import { linesOf, type Lines, type SourceFile } from './dbg-lines'
import type { Run } from './dbg-load'

const maps = new WeakMap<Contract, Map<number, SourceRange>>()
export function rangeAt(c: Contract, pc: number) {
  if (!maps.has(c)) maps.set(c, pcToRange(c.deployedBytecode, c.sourceMap))
  return maps.get(c)!.get(pc)
}

/** Lab artifacts were compiled per sample, so source ids are only unique within one sample. */
const labFile = (c: Contract, file: number) => {
  const sample = c.source.split('/')[0]
  return LAB.find((o) => o.source.startsWith(`${sample}/`) && Number((o as Contract & { sourceId: string }).sourceId) === file)
}

type Builds = Record<string, Build>
function pathOf(c: Contract, file: number, builds: Builds): string | undefined {
  const path = file < 0 ? undefined : c.lab ? labFile(c, file)?.source : (c.embedded ?? builds[c.build ?? ''])?.files[file]
  // Forge writes helpers for `new X()` in tests, which exist only while it compiles.
  return path?.startsWith('foundry-pp/') ? undefined : path
}
/** Is there source for this instruction, and not only compiler-made code? */
export const isMapped = (c: Contract, pc: number, builds: Builds = get().builds): boolean => !!pathOf(c, rangeAt(c, pc)?.file ?? -1, builds)
const isLibrary = (path: string) => /^lib\/|(^|\/)(node_modules|dependencies)\//.test(path)

/**
 * The source lines of a run, and the texts they were found in, so that a later edit does not move them.
 */
export async function loadLines(run: Run, codeOf: (frame: number) => Contract | undefined, builds: Builds): Promise<{ lines: Lines; texts: Record<string, string> }> {
  const ran = new Map<Contract, Set<number>>()
  const code = run.frames.map((f) => codeOf(f.id))
  run.steps.forEach((s, i) => {
    const c = code[run.frameOf[i]]
    if (!c) return
    if (!ran.has(c)) ran.set(c, new Set())
    ran.get(c)!.add(s.pc)
  })
  const files = new Map<Contract, Map<number, SourceFile>>()
  const wanted = new Set<string>()
  for (const [c, pcs] of ran) {
    const m = new Map<number, SourceFile>()
    files.set(c, m)
    for (const file of new Set([...pcs].map((pc) => rangeAt(c, pc)?.file ?? -1))) {
      const path = pathOf(c, file, builds)
      if (!path) continue
      const lab = c.lab ? labFile(c, file) : undefined
      const text = lab ? labSource(lab) : c.embedded?.text[path]
      m.set(file, { path, text: text ?? '', edits: c.lab ? undefined : (c.embedded ?? builds[c.build ?? ''])?.edits[file], own: !isLibrary(path) })
      if (text === undefined && !c.embedded) wanted.add(path)
    }
  }
  const read = Object.fromEntries((await Promise.all([...wanted].map(async (path) => [path, await call<string>('project.read', { path }).catch(() => undefined)] as const)))
    .filter((x): x is [string, string] => x[1] !== undefined))
  for (const m of files.values()) for (const [n, f] of m) if (!f.text) read[f.path] === undefined ? m.delete(n) : m.set(n, { ...f, text: read[f.path] })
  return { lines: linesOf(run, (f) => code[f], (c, n) => files.get(c)?.get(n)), texts: read }
}

/** Length of the longest range in each file, which is that of the contract itself. */
const longest = new WeakMap<Contract, Map<number, number>>()
/** Does `pc` belong to a statement of the user's own code, not of a library or the compiler? */
export function isOwnCode(c: Contract, pc: number, builds: Record<string, Build> = get().builds): boolean {
  const r = rangeAt(c, pc)
  if (!r || r.file < 0) return false
  if (!longest.has(c)) {
    const m = new Map<number, number>()
    for (const x of maps.get(c)!.values()) m.set(x.file, Math.max(m.get(x.file) ?? 0, x.length))
    longest.set(c, m)
  }
  const path = pathOf(c, r.file, builds)
  return !!path && !isLibrary(path) && r.length < longest.get(c)!.get(r.file)!
}

/** What the debugger adds: the lines of the statement it is at, and breakpoints. */
export interface Marks {
  at?: { path: string; line: number; endLine: number; text: string }
  /** Of a line with a breakpoint: whether this run gets there. */
  point: (path: string, line: number) => boolean | undefined
  press: (path: string, line: number, run: boolean) => void
  /** How many there are in all files. */
  count: number
  clear: () => void
}

/** The Solidity behind `pc` of `contract`'s code, or `missing` when there is none. */
export function SourcePane({ contract, pc, stale, missing, builds, texts, marks }: { contract?: Contract; pc: number; /** The step on screen has no line, and this is the last one before it. */ stale?: boolean; missing: string; builds?: Record<string, Build>; /** Sources to show instead of the files as they are now. */ texts?: Record<string, string>; marks?: Marks }) {
  const built = useStore((s) => (builds ?? s.builds)[contract?.build ?? ''])
  const embedded = contract?.embedded
  const run = embedded ?? built
  const fsVersion = useStore((s) => s.fsVersion)
  const range = contract ? rangeAt(contract, pc) : undefined
  const file = range && range.file >= 0 ? range.file : undefined
  const lab = contract?.lab && file !== undefined ? labFile(contract, file) : undefined
  const path = contract && file !== undefined ? pathOf(contract, file, built ? { [contract.build ?? '']: built } : {}) : undefined
  const [loaded, setLoaded] = useState<{ path: string; text?: string; error?: string }>()
  const kept = path ? texts?.[path] : undefined
  useEffect(() => {
    if (!path || lab || embedded || kept !== undefined) return
    let live = true
    call<string>('project.read', { path }).then(
      (text) => live && setLoaded({ path, text }),
      (e) => live && setLoaded({ path, error: errText(e) }),
    )
    return () => void (live = false)
  }, [path, !!lab, !!embedded, fsVersion, kept])
  const text = lab ? labSource(lab) : embedded ? embedded.text[path ?? ''] : kept ?? (loaded && loaded.path === path ? loaded.text : undefined)
  const lines = useMemo(() => {
    if (!range || text === undefined) return
    const edits = contract?.lab ? undefined : run?.edits[range.file]
    const start = originalOffset(range.start, edits)
    const r = byteRangeToLines(text, start, originalOffset(range.start + range.length, edits) - start)
    // Dispatcher and helper code maps to a whole contract; highlight its first line only.
    const whole = r.end.line > r.start.line && /^\s*(abstract\s+)?(contract|library)\b/.test(text.split('\n')[r.start.line - 1])
    return whole ? { start: r.start.line, end: r.start.line, whole: true } : { start: r.start.line, end: r.end.line, whole: false }
  }, [range?.start, range?.length, text, run])
  const at = marks?.at && marks.at.path === path ? { start: marks.at.line, end: marks.at.endLine, whole: false } : lines

  if (!contract) return <Empty title="No source">{missing}</Empty>
  if (!range) return <Empty title="No source">No source map entry for pc {pc} of {contract.name}. Rebuild if the source has changed since deployment.</Empty>
  if (file === undefined || !path) return <Empty title="No source line">This instruction is compiler-generated code in {contract.name}.</Empty>
  if (text === undefined && embedded) return <Empty title="No source">The experiment was exported without the source of {contract.name}.</Empty>
  if (text === undefined) return <Empty title={loaded?.error ? 'Cannot read source' : 'Loading source…'}>{loaded?.error}</Empty>
  return (
    <div className={cx('dbg-source fill', stale && 'stale')}>
      <div className="dbg-source-head">
        <span className="ellipsis">{contract.name} · {path}{at && `:${at.start}`}{at?.whole && ' (contract-level code)'}</span>
        {!!marks?.count && <button type="button" className="dbg-link" onClick={marks.clear}>Remove {marks.count === 1 ? 'the breakpoint' : `${marks.count} breakpoints`}</button>}
        {!contract.lab && !embedded && <button type="button" className="dbg-link" onClick={() => openFile(path, at?.start)}>Open in editor</button>}
      </div>
      {stale && <div className="dbg-stale">This instruction belongs to no line. The last one before it stays on screen.</div>}
      <div className="grow">
        <Code source={text} active={at} onNumber={marks && ((n, held) => marks.press(path, n, held))}
          lineClass={marks && ((n) => { const p = marks.point(path, n); return p === undefined ? undefined : p ? 'break' : 'break idle' })} />
      </div>
    </div>
  )
}
