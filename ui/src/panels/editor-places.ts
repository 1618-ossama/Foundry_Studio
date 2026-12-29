// The places the editor has been at, for Alt+Left and Alt+Right.
export interface Place { path: string; line: number; column: number }
export interface Places { list: Place[]; at: number }

export const NOWHERE: Places = { list: [], at: -1 }
const NEAR = 10
export const MAX_PLACES = 50
const near = (a: Place, b: Place) => a.path === b.path && Math.abs(a.line - b.line) <= NEAR

/** `p` takes the place of the current one if it is near, and follows it otherwise. What was ahead is dropped. */
function add({ list, at }: Places, p: Place): Places {
  const kept = list.slice(0, at + 1)
  const last = kept.at(-1)
  if (last && near(last, p)) kept[kept.length - 1] = p
  else kept.push(p)
  const short = kept.slice(-MAX_PLACES)
  return { list: short, at: short.length - 1 }
}

export const jumped = (places: Places, from: Place | null, to: Place): Places => add(from ? add(places, from) : places, to)

/** Where one step back (-1) or forward (1) leads from `here`, which is null if no file is open. */
export function step(places: Places, here: Place | null, by: -1 | 1): { places: Places; to: Place } | null {
  let { list, at } = places
  if (at < 0) return null
  if (!here) {
    // With nothing open, back means the last place.
    if (by < 0) return { places, to: list[at] }
  } else if (near(list[at], here)) list = list.with(at, here)
  else if (by < 0) ({ list, at } = add(places, here))
  const to = list[at + by]
  return to ? { places: { list, at: at + by }, to } : null
}
