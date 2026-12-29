// The files in docs/ that are for users, cut into the pages that the Docs panel shows.
import guide from '../../../docs/guide.md?raw'
import install from '../../../docs/install.md?raw'
import plugins from '../../../docs/plugins.md?raw'

export interface Topic {
  /** The anchor of its heading. For a page about a panel, that is the panel's title. */
  id: string
  group: string
  title: string
  body: string
}

/** The anchor GitHub gives to a heading, so that links work there and here. */
export const anchor = (heading: string) => heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')

/** `##` starts a group and `###` a page. What stands before the first page of a group is for readers of the file. */
export function cut(text: string): Topic[] {
  const topics: Topic[] = []
  let group = '', fenced = false, open = false
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) fenced = !fenced
    const [, level, title] = (!fenced && /^(##|###) (.+)$/.exec(line)) || []
    if (level === '##') [group, open] = [title, false]
    else if (level === '###') {
      topics.push({ id: anchor(title), group, title, body: '' })
      open = true
    } else if (open) topics[topics.length - 1].body += `${line}\n`
  }
  return topics.map((t) => ({ ...t, body: t.body.trim() }))
}

/** Files of their own on GitHub, and here one page at the end of a group, under the title they have. */
const FILES = [
  { name: 'install.md', text: install, group: 'Start' },
  { name: 'plugins.md', text: plugins, group: 'Plugins' },
].map(({ name, text, group }) => {
  const [first, ...rest] = text.split('\n')
  const title = first.replace(/^# /, '')
  return { name, topic: { id: anchor(title), group, title, body: rest.join('\n').trim() } }
})

export const TOPICS: Topic[] = cut(guide)
for (const { topic } of FILES) TOPICS.splice(TOPICS.findLastIndex((t) => t.group === topic.group) + 1, 0, topic)
for (const t of TOPICS) for (const { name, topic } of FILES) t.body = t.body.replaceAll(`](${name})`, `](#${topic.id})`)
