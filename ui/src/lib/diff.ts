// What is different between two texts, line by line.

export interface DiffLine { sign: ' ' | '-' | '+'; text: string; /** Where it is in the text it belongs to, from 1; of a line in both, in the later one. */ line: number }

/** Above this, what is between the common ends counts as replaced as a whole. It takes 30 MB and a tenth of a second. */
const MOST = 8_000_000

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n'), b = after.split('\n')
  let start = 0, [endA, endB] = [a.length, b.length]
  while (start < endA && start < endB && a[start] === b[start]) start++
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) [endA, endB] = [endA - 1, endB - 1]
  const rows = endA - start, cols = endB - start, out: DiffLine[] = []
  const both = (from: number, to: number) => { for (let j = from; j < to; j++) out.push({ sign: ' ', text: b[j], line: j + 1 }) }
  both(0, start)
  let i = start, j = start
  if (rows * cols <= MOST) {
    // The longest sequence of lines that both have, from each pair of places to the end.
    const wide = cols + 1, longest = new Int32Array((rows + 1) * wide), at = (i: number, j: number) => (i - start) * wide + j - start
    for (let i = endA - 1; i >= start; i--) for (let j = endB - 1; j >= start; j--) longest[at(i, j)] = a[i] === b[j] ? longest[at(i + 1, j + 1)] + 1 : Math.max(longest[at(i + 1, j)], longest[at(i, j + 1)])
    while (i < endA && j < endB) {
      if (a[i] === b[j]) out.push({ sign: ' ', text: b[j], line: (i++, ++j) })
      else if (longest[at(i + 1, j)] >= longest[at(i, j + 1)]) out.push({ sign: '-', text: a[i], line: ++i })
      else out.push({ sign: '+', text: b[j], line: ++j })
    }
  }
  for (; i < endA; i++) out.push({ sign: '-', text: a[i], line: i + 1 })
  for (; j < endB; j++) out.push({ sign: '+', text: b[j], line: j + 1 })
  both(endB, b.length)
  return out
}

/** Leaves out long stretches without a change, but for some lines beside each. A number stands for the lines left out. */
export function folded(lines: DiffLine[], beside = 4): (DiffLine | number)[] {
  const near = new Set<number>()
  lines.forEach((l, k) => { if (l.sign !== ' ') for (let n = k - beside; n <= k + beside; n++) near.add(n) })
  const out: (DiffLine | number)[] = []
  lines.forEach((l, k) => {
    if (near.has(k)) out.push(l)
    else if (typeof out[out.length - 1] === 'number') (out[out.length - 1] as number)++
    else out.push(1)
  })
  // One line takes no more room than saying that it is missing.
  let k = 0
  return out.map((x) => { const was = k; k += typeof x === 'number' ? x : 1; return x === 1 ? lines[was] : x })
}
