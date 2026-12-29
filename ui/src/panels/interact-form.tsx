import { toFunctionSignature, type AbiFunction, type AbiParameter, type Hex } from 'viem'
import { BackendError } from '../backend'
import { Field, Input } from '../components/ui'
import { decodeRevert, parseAmount, parseArg } from '../lib/abi'
import { errText } from '../lib/format'
import { shared } from '../store'
import type { Contract } from '../types'

const placeholder = (p: AbiParameter) =>
  p.type.includes('[') ? '[1, 2]' : p.type.startsWith('tuple') ? '[…] or {…} as JSON' : /^u?int/.test(p.type) ? '0, 1e18, 1.5 ether' : p.type === 'address' ? '0x…' : p.type === 'bool' ? 'true / false' : p.type.startsWith('bytes') ? '0x…' : 'text'

const label = (p: AbiParameter, i: number) => `${p.name || `arg${i}`} (${p.type})`

function problem(p: AbiParameter, raw: string): string | undefined {
  try {
    parseArg(p, raw)
  } catch (e) {
    return errText(e)
  }
}

export interface Parsed { args: unknown[]; errors: (string | undefined)[]; ok: boolean }

/** Every argument is required, except that an empty string or bytes field means an empty value. */
export function parseAll(inputs: readonly AbiParameter[], raw: string[]): Parsed {
  const args: unknown[] = []
  const errors = inputs.map((p, i) => {
    const text = raw[i] ?? ''
    if (!text.trim() && p.type !== 'string') {
      if (p.type !== 'bytes') return 'Required'
      args[i] = '0x'
      return
    }
    try {
      args[i] = p.type === 'string' ? text : parseArg(p, text)
    } catch (e) {
      return errText(e)
    }
  })
  return { args, errors, ok: errors.every((e) => !e) }
}

export function ParamInputs({ inputs, values, onValues, submitted, onSubmit }: { inputs: readonly AbiParameter[]; values: string[]; onValues: (v: string[]) => void; submitted: boolean; onSubmit?: () => void }) {
  const errors = parseAll(inputs, values).errors
  return inputs.map((p, i) => (
    <Field key={i} label={label(p, i)} error={submitted || (p.type !== 'string' && values[i]?.trim() && problem(p, values[i])) ? errors[i] : undefined}>
      <Input mono value={values[i] ?? ''} placeholder={placeholder(p)} onKeyDown={(e) => e.key === 'Enter' && onSubmit?.()}
        onValue={(v) => onValues(Array.from({ length: inputs.length }, (_, n) => (n === i ? v : values[n] ?? '')))} />
    </Field>
  ))
}

export function parseValue(raw: string): { wei: bigint; error?: string } {
  if (!raw.trim()) return { wei: 0n }
  try {
    const wei = parseAmount(raw)
    return wei < 0n ? { wei: 0n, error: 'Value cannot be negative' } : { wei }
  } catch (e) {
    return { wei: 0n, error: errText(e) }
  }
}

export const ValueField = ({ value, onValue }: { value: string; onValue: (v: string) => void }) => (
  <Field label="Value to send" hint="Wei, or with a unit: 1 ether, 5 gwei" error={parseValue(value).error}>
    <Input mono value={value} placeholder="0" onValue={onValue} />
  </Field>
)

export const signature = (f: AbiFunction) => toFunctionSignature(f)

export interface Failure { message: string; data?: Hex; reverted: boolean }

/** A revert is an expected outcome here, described rather than thrown. */
export function failure(e: unknown, c: Contract): Failure {
  const raw = e instanceof BackendError ? e.data : (e as { data?: unknown }).data
  const data = typeof raw === 'string' && raw.startsWith('0x') ? (raw as Hex) : undefined
  const reason = decodeRevert(data, [c, ...shared.known()])
  const text = errText(e)
  const reverted = !!reason || /revert/i.test(text)
  return { data, reverted, message: reason ? `Reverted: ${reason}` : reverted && data === '0x' ? 'Reverted without a reason' : text }
}
