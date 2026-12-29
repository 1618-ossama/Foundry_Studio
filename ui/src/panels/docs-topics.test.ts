import { describe, expect, it } from 'vitest'
import docks from '../docks.tsx?raw'
import { anchor, cut, TOPICS } from './docs-topics'

describe('the guide as pages', () => {
  it('has a page for every panel, under its title', () => {
    const titles = [...docks.matchAll(/^ {2}'?[\w-]+'?: \{ title: '([^']+)'/gm)].map((m) => m[1])
    expect(titles.length).toBeGreaterThan(30)
    expect(titles.filter((t) => !TOPICS.some((x) => x.id === anchor(t)))).toEqual([])
  })

  it('has pages that can be told apart, and none that is empty', () => {
    expect(new Set(TOPICS.map((t) => t.id)).size).toBe(TOPICS.length)
    expect(TOPICS.filter((t) => t.body.length < 40 || !t.group).map((t) => t.title)).toEqual([])
  })

  it('links to pages, or to headings of the same page', () => {
    const lost = TOPICS.flatMap((t) => {
      const headings = [...t.body.matchAll(/^#+ (.+)$/gm)].map((m) => anchor(m[1]))
      return [...t.body.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]).filter((id) => !TOPICS.some((x) => x.id === id) && !headings.includes(id))
    })
    expect(lost).toEqual([])
    expect(TOPICS.filter((t) => /\]\((plugins|install|guide)\.md/.test(t.body)).map((t) => t.title)).toEqual([])
  })

  it('takes a # in code for code', () => {
    expect(cut('## G\nleft out\n### A b & c\nx\n```sh\n### no page\n```\n### D\ny')).toEqual([
      { id: 'a-b--c', group: 'G', title: 'A b & c', body: 'x\n```sh\n### no page\n```' },
      { id: 'd', group: 'G', title: 'D', body: 'y' },
    ])
  })
})
