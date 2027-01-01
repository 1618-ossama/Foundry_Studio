import { formatUnits } from 'viem'

export const short = (h?: string | null, n = 4) => (!h ? '—' : h.length <= 2 + n * 2 ? h : `${h.slice(0, 2 + n)}…${h.slice(-n)}`)
/** The end of each path that no other of them has: `Vault.sol`, or `old/Vault.sol` if there are two. */
export function endings(paths: Iterable<string>): Map<string, string> {
  const out = new Map<string, string>()
  let left = [...new Set(paths)]
  for (let n = 1; left.length; n++) {
    const end = (p: string) => p.split('/').slice(-n).join('/')
    const times = new Map<string, number>()
    for (const p of left) times.set(end(p), (times.get(end(p)) ?? 0) + 1)
    const done = (p: string) => times.get(end(p)) === 1 || end(p) === p
    for (const p of left) if (done(p)) out.set(p, end(p))
    left = left.filter((p) => !done(p))
  }
  return out
}

export const int = (n: number | bigint | string) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 })
export const compact = (n: number) => (Math.abs(n) < 10_000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 }))
export function eth(wei: bigint | string, digits = 4): string {
  const v = BigInt(wei)
  const n = Number(formatUnits(v, 18))
  if (v !== 0n && Math.abs(n) < 10 ** -digits) return `${formatUnits(v, 9)} gwei`
  return `${n.toLocaleString('en-US', { maximumFractionDigits: digits })} ETH`
}
export const wad = (v: bigint, digits = 2) => Number(formatUnits(v, 18)).toLocaleString('en-US', { maximumFractionDigits: digits })

/** What `app.zone` answers: minutes east of UTC, and since when in milliseconds each later difference holds. */
export interface Zone { first: number; changes: [number, number][] }
let zone: Zone | null = null
export const setZone = (z: Zone | null) => void (zone = z)
/** By the operating system's rules; the browser's own may be years old. They serve only until those are here. */
function offset(ms: number): number {
  if (!zone) return -new Date(ms).getTimezoneOffset()
  let low = 0, high = zone.changes.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (zone.changes[middle][0] <= ms) low = middle + 1
    else high = middle
  }
  return low ? zone.changes[low - 1][1] : zone.first
}
/** A Date whose UTC fields are what the clock on the wall showed at this moment. */
export const wall = (ms: number) => new Date(ms + (offset(ms) || 0) * 60_000)
export const dateTime = (ms: number) => wall(ms).toLocaleString('en-GB', { timeZone: 'UTC' })
export const time = (hexSeconds: string) => dateTime(Number(hexSeconds) * 1000)
/** Of a time in milliseconds: the hour and minute, and the second if asked for. */
export const clock = (ms: number, seconds = false) => wall(ms).toLocaleTimeString('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', ...(seconds && { second: '2-digit' }) })
export const duration = (ms: number) => (ms < 1000 ? `${int(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))
