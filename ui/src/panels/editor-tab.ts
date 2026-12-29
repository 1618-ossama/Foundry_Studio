// Ways out of the editor by keyboard: Ctrl+M makes Tab move the focus, and Escape lets the next Tab do so.
import { useEffect, useState } from 'react'
import { TabFocus } from 'monaco-editor/editor/browser/config/tabFocus'

export function useTabMovesFocus(): boolean {
  const [moves, setMoves] = useState(() => TabFocus.getTabFocusMode())
  useEffect(() => {
    const sub = TabFocus.onDidChangeTabFocus(setMoves)
    return () => sub.dispose()
  }, [])
  return moves
}

export const indentWithTab = () => TabFocus.setTabFocusMode(false)

/**
 * An Escape that the editor had something to close with arrives here as stopped. That its default is
 * prevented says nothing: in the packaged app the editor types into a text field, and prevents it always.
 * The Tab after it is kept from the editor, so the browser moves the focus.
 */
export function escapeThenTab(host: HTMLElement): () => void {
  let armed = false
  const before = (e: KeyboardEvent) => {
    if (e.key === 'Shift' || e.key === 'Escape') return
    if (armed && e.key === 'Tab' && !(e.ctrlKey || e.altKey || e.metaKey)) e.stopPropagation()
    armed = false
  }
  const after = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !e.cancelBubble && (e.target as Element).matches('.native-edit-context, textarea.inputarea')) armed = true
  }
  const off = () => void (armed = false)
  host.addEventListener('keydown', before, true)
  host.addEventListener('keydown', after)
  host.addEventListener('pointerdown', off, true)
  host.addEventListener('focusout', off)
  return () => {
    host.removeEventListener('keydown', before, true)
    host.removeEventListener('keydown', after)
    host.removeEventListener('pointerdown', off, true)
    host.removeEventListener('focusout', off)
  }
}
