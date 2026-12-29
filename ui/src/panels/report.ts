// Saves results as files in reports/. The backend never writes over a file or through a link.
import { call } from '../backend'
import { get, guard, openFile, refreshFiles, toast } from '../store'
import { stamp } from './report-model'

/** The editor does not open larger files. */
const OPENABLE = 4 << 20

export async function saveReport(kind: 'tests' | 'mutation' | 'coverage', content: unknown, secrets: unknown[] = []) {
  await guard(async () => {
    const { path, bytes } = await call<{ path: string; bytes: number }>('report.save', {
      root: get().project?.root, kind, stamp: stamp(new Date()), content, secrets: secrets.filter((s) => typeof s === 'string' && s),
    })
    refreshFiles()
    toast('info', `Saved to ${path}`, undefined, bytes <= OPENABLE ? { label: 'Open', run: () => openFile(path) } : undefined)
  })
}
