import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { useMemo, type MouseEvent } from 'react'

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

/** Raw HTML is escaped to show it as written; links render as plain text. */
const renderer = new marked.Renderer()
renderer.html = ({ text }) => escape(text)
renderer.link = function ({ href, tokens }) {
  return `<span class="link" title="${escape(href)}">${this.parser.parseInline(tokens)}</span>`
}
renderer.image = () => ''

/** The same for the app's own guide, whose pages link to each other. Links to files next to it lead nowhere here. */
const guide = new marked.Renderer()
Object.assign(guide, { html: renderer.html, image: renderer.image })
guide.link = function (link) {
  if (link.href.startsWith('#')) return `<a href="${escape(link.href)}">${this.parser.parseInline(link.tokens)}</a>`
  return /^https?:/.test(link.href) ? renderer.link.call(this, link) : this.parser.parseInline(link.tokens)
}
/**
 * Plugins and experiment files supply this text, and the renderer alone is no barrier: after an
 * inline `<code>`, marked passes malformed tags through. Nothing here can load, link or submit.
 */
const SAFE = {
  ALLOWED_TAGS: ['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'code', 'pre', 'em', 'strong', 'del', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span'],
  ALLOWED_ATTR: ['class', 'title', 'align', 'start'],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
}
const LINKED = { ...SAFE, ALLOWED_TAGS: [...SAFE.ALLOWED_TAGS, 'a'], ALLOWED_ATTR: [...SAFE.ALLOWED_ATTR, 'href'] }
export const render = (text: string, linked = false) => DOMPurify.sanitize(marked.parse(text, { renderer: linked ? guide : renderer, async: false }), linked ? LINKED : SAFE)

/** `onLink` is for text of the app's own: it makes links to `#anchor` work and is told the anchor. */
export function Markdown({ text, onLink }: { text: string; onLink?: (anchor: string) => void }) {
  const linked = Boolean(onLink)
  const html = useMemo(() => render(text, linked), [text, linked])
  const click = (e: MouseEvent) => {
    const href = (e.target as Element).closest('a')?.getAttribute('href')
    if (!href) return
    e.preventDefault()
    onLink?.(href.slice(1))
  }
  return <div className="md" onClick={linked ? click : undefined} dangerouslySetInnerHTML={{ __html: html }} />
}
