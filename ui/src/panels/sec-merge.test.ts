import { describe, expect, it } from 'vitest'
import { merge, type Report, type Severity } from './sec-merge'

const r = (tool: string, id: string, line: number | null, severity: Severity = 'medium', lines?: number[], file: string | null = 'src/A.sol'): Report =>
  ({ tool, id, line, severity, lines, file, message: `${tool} ${id}`, help: null, column: null })

describe('merge', () => {
  it('joins the same kind of flaw on a shared line, keeping the first wording and the worst severity', () => {
    const out = merge([r('forge lint', 'missing-zero-check', 10, 'low'), r('slither', 'missing-zero-check', 12, 'high', [10, 12])])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ id: 'missing-zero-check', line: 10, severity: 'high', message: 'forge lint missing-zero-check' })
    expect(out[0].sources.map((s) => s.tool)).toEqual(['forge lint', 'slither'])
  })

  it('calls it silenced only if the project silences every tool that reports it', () => {
    const of = (a: boolean, b: boolean) => merge([{ ...r('forge lint', 'tx-origin', 3), silenced: a }, { ...r('slither', 'tx-origin', 3), silenced: b }])[0].silenced
    expect([of(true, true), of(true, false), of(false, true), of(false, false)]).toEqual([true, false, false, false])
  })

  it('knows the names that Slither gives to the same flaw', () => {
    expect(merge([r('forge lint', 'reentrancy-no-eth', 19), r('slither', 'reentrancy-eth', 19)])).toHaveLength(1)
    expect(merge([r('forge lint', 'block-timestamp', 4), r('slither', 'timestamp', 4)])).toHaveLength(1)
    expect(merge([r('forge lint', 'unchecked-call', 7), r('slither', 'unchecked-lowlevel', 7)])).toHaveLength(1)
  })

  it('keeps apart other kinds, other lines, other files and two reports of one tool', () => {
    const out = merge([
      r('forge lint', 'tx-origin', 11),
      r('slither', 'low-level-calls', 11),
      r('slither', 'tx-origin', 30),
      r('slither', 'tx-origin', 11, 'medium', undefined, 'src/B.sol'),
      r('slither', 'tx-origin', 40),
      r('slither', 'tx-origin', 40),
    ])
    expect(out).toHaveLength(6)
  })

  it('does not join reports without a location, and sorts by place', () => {
    const out = merge([r('slither', 'solc-version', null, 'info', [], null), r('forge lint', 'solc-version', null, 'info', [], null), r('slither', 'b', 9), r('slither', 'a', 2)])
    expect(out.map((f) => f.line)).toEqual([null, null, 2, 9])
  })
})
