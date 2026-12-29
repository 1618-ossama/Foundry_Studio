import { useEffect, useRef, useState } from 'react'
import { Badge, ErrorBox, Field, Input } from '../components/ui'
import { parseAmount } from '../lib/abi'
import { runTool } from '../lib/chain'
import { errText } from '../lib/format'
import { get } from '../store'
import type { Check, Results } from './learn-types'

/** Runs one action at a time, keeping its failure next to the form. */
export function useRun() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ message: string; detail?: string }>()
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => void (alive.current = false)
  }, [])
  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    try {
      await f()
    } catch (e) {
      if (alive.current) setError({ message: errText(e), detail: (e as { detail?: string }).detail })
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  return { busy, run, box: error && <ErrorBox error={error.message} detail={error.detail} /> }
}

/** `$account1` and `$rpc` in lesson data stand for live values; other names are deployed contracts. */
export function resolveRefs(text: string, names: Record<string, string> = {}): string {
  return text.replace(/\$(\w+)/g, (m, key: string) => {
    if (names[key]) return names[key]
    const account = key.match(/^account(\d+)$/)
    if (account) {
      const a = get().accounts[Number(account[1])]
      if (a) return a
      throw new Error(`${m}: the node has no such unlocked account. Start a local Anvil node.`)
    }
    if (key === 'rpc' && get().node.url) return get().node.url!
    throw new Error(key === 'rpc' ? 'Start Anvil first: this command reads the chain.' : `${m} is not defined. Deploy the contracts first.`)
  })
}

export const tool = (name: 'cast' | 'forge', args: string[]) => runTool(name, args)

const number = (s: string): bigint | undefined => {
  try {
    return parseAmount(s.replace(/,/g, ''))
  } catch {
    return undefined
  }
}
export const sameAnswer = (guess: string, actual: string) => {
  const [a, b] = [number(guess), number(actual)]
  return a !== undefined && b !== undefined ? a === b : guess.trim().toLowerCase() === actual.trim().toLowerCase()
}

export function Prediction({ check, results }: { check: Check; results?: Results }) {
  const [guess, setGuess] = useState('')
  const actual = results?.[check.key]
  return (
    <div className="learn-check">
      <Field label={check.question} hint={actual === undefined ? check.hint ?? 'Type a prediction, then run the experiment.' : undefined}>
        <Input mono value={guess} onValue={setGuess} placeholder="Your prediction" />
      </Field>
      {actual !== undefined && guess.trim() !== '' && (
        <div className="row" role="status">
          {sameAnswer(guess, actual) ? <Badge tone="good">Matches the run</Badge> : <Badge tone="critical">Differs from the run</Badge>}
          <span className="muted">Observed</span> <code className="learn-wrap">{actual}</code>
        </div>
      )}
    </div>
  )
}
