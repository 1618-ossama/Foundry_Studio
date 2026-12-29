// The end of what programs print. Nobody reads the beginning of a flood, and drawing it stops the page.

/** The most lines kept of one run or log. */
export const KEPT = 2000
/** The most characters drawn at once: laying out megabytes of text takes seconds. */
const DRAWN = 200_000

/** `lines` and then `more`, of which the last are kept, and how many were dropped. */
export function append<T>(lines: T[], more: T[]): { lines: T[]; dropped: number } {
  const all = [...lines, ...more]
  const dropped = Math.max(0, all.length - KEPT)
  return { lines: dropped ? all.slice(dropped) : all, dropped }
}

/** As one text, which costs a fraction of an element for each line, and how many lines are not in it. */
export function drawn(lines: string[], earlier = 0): string {
  let from = lines.length
  for (let size = 0; from > 0 && (size += lines[from - 1].length + 1) <= DRAWN; from--);
  const left = earlier + from
  return `${left ? `… ${left.toLocaleString('en-US')} earlier line${left === 1 ? '' : 's'} not shown\n` : ''}${lines.slice(from).join('\n')}`
}
