import { useEffect, useMemo, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react'
import { Badge, cx, type Tone } from '../components/ui'
import { endings, errText } from '../lib/format'
import { openFile, useStore } from '../store'
import type { Contract } from '../types'
import { since } from './audit-changes'
import type { Severity, Status } from './audit-model'
import { readVersions, typing, useAudit } from './audit-state'

export const SEVERITY: Record<Severity, { word: string; tone: Tone }> = {
  critical: { word: 'Critical', tone: 'critical' }, high: { word: 'High', tone: 'critical' }, medium: { word: 'Medium', tone: 'serious' }, low: { word: 'Low', tone: 'warning' }, info: { word: 'Info', tone: 'neutral' },
}
export const STATUS: Record<Status, { word: string; tone: Tone }> = {
  open: { word: 'Open', tone: 'warning' }, fixed: { word: 'Fixed', tone: 'good' }, accepted: { word: 'Risk accepted', tone: 'neutral' }, rejected: { word: 'Not a flaw', tone: 'neutral' },
}
export const SeverityBadge = ({ of }: { of: Severity }) => <Badge tone={SEVERITY[of].tone}>{SEVERITY[of].word}</Badge>
export const StatusBadge = ({ of }: { of: Status }) => <Badge tone={STATUS[of].tone}>{STATUS[of].word}</Badge>

/** Text of one line with `code` in it. */
export const inline = (text: string): ReactNode => text.split(/`([^`]+)`/).map((t, i) => (i % 2 ? <code key={i} className="mono">{t}</code> : t))

let named: { of?: Contract[]; short: Map<string, string> } = { short: new Map() }
/** Names a file of the project by its name alone, or by as much of its path as tells it from others of that name. */
export function useShort() {
  const of = useStore((s) => s.contracts)
  if (named.of !== of) named = { of, short: endings(of.map((c) => c.source)) }
  return (file: string) => named.short.get(file) ?? file.split('/').pop()!
}
export const Place = ({ file, line }: { file: string; line: number }) => {
  const short = useShort()
  return <button type="button" className="aud-link mono" title={file} onClick={() => openFile(file, line || 1)}>{short(file)}{line ? `:${line}` : ''}</button>
}

/** Keeps the sources and the version they are compared with up to date while something shows them. Returns why that fails. */
export function useVersions(): string | undefined {
  const files = useStore((s) => s.fsVersion), scope = useAudit((s) => s.audit?.scope)
  const [error, setError] = useState<string>()
  useEffect(() => {
    let live = true
    readVersions().then(() => live && setError(undefined), (e) => live && setError(errText(e)))
    return () => void (live = false)
  }, [files, scope])
  return error
}

/** What is different from the version that the audit keeps, if it keeps one. */
export function useSince() {
  const kept = useAudit((s) => s.kept), texts = useAudit((s) => s.texts), contracts = useStore((s) => s.contracts)
  return useMemo(() => (kept && texts ? since(kept, texts, contracts) : undefined), [kept, texts, contracts])
}

/**
 * Keeps what is typed to itself until a pause or until the field is left, so that not every letter
 * writes the file.
 */
export function Text({ value, onValue, rows, mono, ...rest }: { value: string; onValue: (v: string) => void; rows?: number; mono?: boolean } & Omit<InputHTMLAttributes<HTMLInputElement & HTMLTextAreaElement>, 'value' | 'onChange' | 'rows'>) {
  const [draft, setDraft] = useState<string>()
  const latest = useRef({ draft, onValue })
  latest.current = { draft, onValue }
  const commit = () => {
    const { draft, onValue } = latest.current
    if (draft === undefined) return
    latest.current.draft = undefined
    setDraft(undefined)
    onValue(draft)
  }
  useEffect(() => {
    if (draft === undefined) return
    const t = setTimeout(commit, 600)
    return () => clearTimeout(t)
  }, [draft])
  // Closing the panel, the project or this finding must not lose the last words.
  useEffect(() => {
    const last = () => commit()
    typing.add(last)
    return () => {
      typing.delete(last)
      last()
    }
  }, [])
  const props = { ...rest, value: draft ?? value, onBlur: commit, className: cx('input', mono && 'mono') }
  return rows ? <textarea {...props} rows={rows} onChange={(e) => setDraft(e.target.value)} /> : <input {...props} onChange={(e) => setDraft(e.target.value)} />
}
