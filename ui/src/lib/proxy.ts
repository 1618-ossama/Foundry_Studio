// Whose variables an account's storage holds, when the code that works on it is another contract's.
import type { Hex } from 'viem'
import type { Contract, StorageLayout } from '../types'
import { short } from './format'

/** Slots with a fixed meaning (ERC-1967): keccak256 of a name, less one, so that no variable can be there. */
export const IMPLEMENTATION: Hex = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
export const BEACON: Hex = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50'
const ADMIN: Hex = '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103'
const FIXED = new Map([[IMPLEMENTATION, 'implementation'], [BEACON, 'beacon'], [ADMIN, 'admin']].map(([slot, name]) => [BigInt(slot), `${name} (ERC-1967)`]))
export const fixedSlot = (slot: Hex): string | undefined => FIXED.get(BigInt(slot))

/** The address in a word, if it holds nothing else. */
export const addressIn = (word: Hex): Hex | undefined => {
  const h = word.slice(2).padStart(64, '0')
  return /^0{24}(?!0{40})/.test(h) ? `0x${h.slice(24)}` : undefined
}

/** One call: whose storage it worked on, and whose code did. */
export interface Worked { storage?: Hex | null; code?: Hex | null }
/**
 * The layouts that say what is in an account's storage: its own, and those of the contracts whose code was
 * seen to work on it. This comes from the run itself, so it holds for any kind of proxy and for the time of
 * the run, whatever the proxy points to now.
 */
export function layoutsOf(account: Hex | null | undefined, calls: Worked[], contract: (a: Hex) => Contract | undefined): StorageLayout[] {
  if (!account) return []
  const same = (a?: Hex | null) => a?.toLowerCase() === account.toLowerCase()
  const found = [account, ...calls.filter((c) => same(c.storage) && c.code && !same(c.code)).map((c) => c.code!)].map((a) => contract(a)?.storageLayout)
  return [...new Set(found.filter((l): l is StorageLayout => !!l?.storage.length))]
}

/** Who worked on whose storage in a debugger run, each pair once. */
export const workedIn = (frames: { storageAddress: Hex | null; codeAddress: Hex | null }[]): Worked[] =>
  [...new Map(frames.map((f) => [`${f.storageAddress}${f.codeAddress}`, { storage: f.storageAddress, code: f.codeAddress }])).values()]

/** What different layouts call one slot. Two names mean that two contracts use it for different things. */
export const together = (names: (string | undefined)[]): string | undefined => [...new Set(names.filter(Boolean))].join(' or ') || undefined

export const showAddress = (word: Hex, name: (a: Hex) => string | undefined): string => {
  const a = addressIn(word)
  return a ? name(a) ?? short(a) : 'none'
}

const checked = new Map<string, boolean>()
/** Whether code has a DELEGATECALL, so that it can work for another contract's. Data after a PUSH is no code. */
export function delegates(code: string | undefined): boolean {
  if (!code) return false
  if (!checked.has(code)) {
    let found = false
    for (let i = 2; i < code.length && !found; i += 2) {
      const op = Number.parseInt(code.slice(i, i + 2), 16)
      found = op === 0xf4
      if (op >= 0x60 && op <= 0x7f) i += (op - 0x5f) * 2
    }
    checked.set(code, found)
  }
  return checked.get(code)!
}
