/** Joins what forge lint and Slither report, so that one flaw is listed once. */
import type { Anchor } from '../lib/solidity'

export type Severity = 'high' | 'medium' | 'low' | 'info' | 'gas' | 'size'
export interface Report {
  tool: string
  severity: Severity
  id: string
  message: string
  help: string | null
  detail?: string
  file: string | null
  line: number | null
  column: number | null
  /** Every line the tool points at; `line` alone if it gives only one. */
  lines?: number[]
  /** The code at `line` when this was reported. */
  anchor?: Anchor
  /** The project keeps the tool from reporting it, by its settings or by a comment in the code. Of a finding: every tool that has it. */
  silenced?: boolean
}
/** One place and one kind of flaw. `id`, `message` and the position come from the first source. */
export interface Finding extends Report { sources: Report[] }

export const TOOL_NAMES: Record<string, string> = { 'forge lint': 'forge lint', slither: 'Slither' }

const ORDER: Severity[] = ['high', 'medium', 'low', 'info', 'gas', 'size']

// Slither's detector names, under the lint id for the same kind of flaw where that has another name.
const SAME: Record<string, string[]> = {
  'reentrancy-no-eth': ['reentrancy-eth'],
  'arbitrary-send-erc20': ['arbitrary-send-erc20-permit'],
  'unchecked-call': ['unchecked-lowlevel', 'unchecked-send'],
  'erc20-unchecked-transfer': ['unchecked-transfer'],
  'block-timestamp': ['timestamp'],
  'could-be-immutable': ['immutable-states'],
  'could-be-constant': ['constable-states'],
}
const CLASS = new Map(Object.entries(SAME).flatMap(([name, ids]) => ids.map((id) => [id, name])))
export const classOf = (id: string) => CLASS.get(id) ?? id

/**
 * Two reports are one finding if different tools name the same kind of flaw on a shared line of a
 * file. Two reports of the same tool always stay apart: it meant two things. Put the tool whose
 * wording should be kept first.
 */
export function merge(reports: Report[]): Finding[] {
  const groups = new Map<string, { finding: Finding; lines: Set<number> }[]>()
  const out: Finding[] = []
  for (const r of reports) {
    const lines = r.lines?.length ? r.lines : r.line === null ? [] : [r.line]
    const key = `${r.file}\0${classOf(r.id)}`
    const group = groups.get(key) ?? []
    groups.set(key, group)
    const same = group.find((g) => g.finding.sources.every((s) => s.tool !== r.tool) && lines.some((l) => g.lines.has(l)))
    if (same) {
      same.finding.sources.push(r)
      if (ORDER.indexOf(r.severity) < ORDER.indexOf(same.finding.severity)) same.finding.severity = r.severity
      same.finding.silenced &&= r.silenced
      lines.forEach((l) => same.lines.add(l))
    } else {
      const finding = { ...r, sources: [r] }
      group.push({ finding, lines: new Set(lines) })
      out.push(finding)
    }
  }
  return out.sort((a, b) => (a.file ?? '').localeCompare(b.file ?? '') || (a.line ?? 0) - (b.line ?? 0))
}
