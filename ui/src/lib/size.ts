// The size of everything on screen. In the app the whole webview is zoomed, which keeps the mouse
// positions that Monaco, xterm and the dock measure in step with what is drawn.
import { create } from 'zustand'
import { call, isTauri } from '../backend'
import { errText } from './format'
import { toast } from '../store'

export const SIZES = [90, 100, 110, 125, 150, 175]
export const useSize = create(() => ({ size: 100 }))

async function apply(size: number) {
  useSize.setState({ size })
  if (isTauri) {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview')
    await getCurrentWebview().setZoom(size / 100)
  } else document.documentElement.style.zoom = String(size / 100)
}

export async function loadSize() {
  const kept = (await call('store.get', { key: 'settings' }))?.textSize
  if (SIZES.includes(kept)) await apply(kept)
}

// One after the other: a held key would otherwise let an older size be written over a newer one.
let writing: Promise<unknown> = Promise.resolve()
export function setSize(size: number) {
  // Shown at once, so that quick presses add up.
  const shown = apply(size)
  writing = writing
    .then(async () => {
      await shown
      const settings = await call('store.get', { key: 'settings' })
      await call('store.set', { key: 'settings', value: { ...settings, textSize: size } })
    })
    .catch((e) => toast('error', `The text size was not kept: ${errText(e)}`, undefined, undefined, 'text-size'))
  return writing
}

/** What a key asks for: a step up or down, back to normal, or nothing. */
export function sizeFor(key: string, from: number): number | null {
  const at = SIZES.indexOf(from)
  if (key === '=' || key === '+') return SIZES[Math.min(at + 1, SIZES.length - 1)]
  if (key === '-') return SIZES[Math.max(at - 1, 0)]
  return key === '0' ? 100 : null
}

/** For the whole window, before the editor and the terminal see the key. */
export function sizeKeys() {
  const key = (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return
    // Both 0 keys by their place: some layouts type a letter there, and the keypad's types Insert with NumLock off.
    const next = sizeFor(e.code === 'Digit0' || e.code === 'Numpad0' ? '0' : e.key, useSize.getState().size)
    if (next === null) return
    e.preventDefault()
    e.stopPropagation()
    if (next !== useSize.getState().size) void setSize(next)
  }
  window.addEventListener('keydown', key, true)
  return () => window.removeEventListener('keydown', key, true)
}
