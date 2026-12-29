// How the last build ended, in the words that every panel uses for it.
import { clock, duration } from './format'

/** Of this session. One that was cancelled or not allowed to run leaves it as it was. */
export type LastBuild =
  | { state: 'never' }
  | { state: 'ok' | 'errors'; at: number; ms: number }
  /** There is no result, or none that says what is wrong with the code. `kind` is that of the backend's error. */
  | { state: 'failed'; at: number; message: string; detail?: string; kind?: string }

export interface BuildText {
  state: LastBuild['state'] | 'building'
  /** A few words, for the status bar. */
  short: string
  title: string
  /** What it means or what to do, as a sentence. */
  text: string
}

export function buildText(building: boolean, last: LastBuild, errors: number): BuildText {
  if (building) return { state: 'building', short: 'Building…', title: 'Building…', text: 'The result appears here.' }
  switch (last.state) {
    case 'never':
      return { state: 'never', short: 'Not built yet', title: 'Not built yet in this session', text: 'Build the project to check it for errors.' }
    case 'ok':
      return { state: 'ok', short: `Built ${clock(last.at)}`, title: 'No errors', text: `Built at ${clock(last.at)} in ${duration(last.ms)}.` }
    case 'errors': {
      const count = `${errors} error${errors === 1 ? '' : 's'}`
      return { state: 'errors', short: count, title: count, text: `The build at ${clock(last.at)} failed.` }
    }
    case 'failed':
      return { state: 'failed', short: 'Build failed', title: 'The build failed', text: last.message }
  }
}
