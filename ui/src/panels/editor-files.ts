// Finding a file of the project by parts of its path.
export interface Entry { name: string; path: string; children?: Entry[] }

export const filesOf = (entries: Entry[]): string[] => entries.flatMap((e) => (e.children ? filesOf(e.children) : [e.path]))

/** Whether the letters of `word` appear in `text` in this order. */
function scattered(text: string, word: string) {
  let i = 0
  for (const c of text) if (c === word[i]) i++
  return i === word.length
}

function score(path: string, word: string): number {
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (name === word || name.startsWith(`${word}.`)) return 100
  if (name.startsWith(word)) return 80
  if (name.includes(word)) return 60
  if (path.startsWith(word) || path.includes(`/${word}`)) return 50
  if (path.includes(word)) return 40
  if (scattered(name, word)) return 20
  return scattered(path, word) ? 10 : 0
}

const dependency = (path: string) => Number(path.startsWith('lib/'))

/** Best first, the project's own before `lib/`. With nothing typed, the files opened lately lead. */
export function findFiles(files: string[], query: string, recent: string[], max = 50): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const age = (path: string) => (recent.includes(path) ? recent.indexOf(path) : recent.length)
  const hits = files.flatMap((path) => {
    const scores = words.map((w) => score(path.toLowerCase(), w))
    return scores.includes(0) ? [] : [{ path, score: scores.reduce((a, b) => a + b, 0) }]
  })
  hits.sort((a, b) =>
    (words.length ? dependency(a.path) - dependency(b.path) || b.score - a.score : age(a.path) - age(b.path) || dependency(a.path) - dependency(b.path))
    || age(a.path) - age(b.path)
    || (words.length ? a.path.length - b.path.length : 0)
    || a.path.localeCompare(b.path))
  return hits.slice(0, max).map((h) => h.path)
}
