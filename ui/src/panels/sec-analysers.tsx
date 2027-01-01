// Analysers that are not part of Foundry: whether one is there, how to get it, and running it.
import { useEffect, useRef, useState } from 'react'
import { call } from '../backend'
import { Button, ErrorBox, Modal } from '../components/ui'
import { errText } from '../lib/format'
import { get, useStore } from '../store'
import { anchored, setResult, useScan } from './scan-state'
import { TOOL_NAMES, type Report } from './sec-merge'

interface Analyser { name: string; path: string | null; version: string | null; install: string }
interface Run { busy?: boolean; note?: string; error?: { message: string; detail?: string } }

/** Projects whose owner has read what running an analyser does, for this session. */
const trusted = new Set<string>()

export function Analysers() {
  const results = useScan((s) => s.external)
  const root = useStore((s) => s.project!.root)
  const fsVersion = useStore((s) => s.fsVersion)
  const jobs = useStore((s) => s.jobs)
  const [tools, setTools] = useState<Analyser[]>()
  const [runs, setRuns] = useState<Record<string, Run>>({})
  const [ask, setAsk] = useState<string>()
  const cancelled = useRef(new Set<string>())
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => void (alive.current = false)
  }, [])

  const check = async () => {
    const found = await call<Analyser[]>('analysers.status')
    if (alive.current) setTools(found)
  }
  useEffect(() => void check().catch(() => setTools([])), [])

  const run = async (name: string) => {
    trusted.add(root)
    setAsk(undefined)
    cancelled.current.delete(name)
    const version = fsVersion
    const put = (r: Run) => setRuns((all) => ({ ...all, [name]: r }))
    put({ busy: true })
    setResult(name)
    try {
      const found = await anchored(await call<Report[]>('analysers.run', { tool: name }))
      // The result is kept also if this panel was closed meanwhile, but not for another project.
      if (get().project?.root === root) setResult(name, { found, version })
      if (alive.current) put({})
    } catch (e) {
      if (!alive.current) return
      put(cancelled.current.has(name) ? { note: 'Cancelled' } : { error: { message: errText(e), detail: (e as { detail?: string }).detail } })
    }
  }

  const job = (name: string) => jobs.findLast((j) => j.tool === name && j.code === undefined)
  const cancel = async (name: string) => {
    const running = job(name)
    if (!running) return
    cancelled.current.add(name)
    await call('job.cancel', { id: running.id })
  }

  if (!tools?.length) return null
  return (
    <div className="sec-tools" role="group" aria-label="External analysers">
      {tools.map((t) => {
        const label = TOOL_NAMES[t.name], r = runs[t.name] ?? {}, result = results[t.name]
        // The job outlives the panel if that is closed during a run.
        const busy = r.busy || Boolean(job(t.name))
        const last = busy ? job(t.name)?.lines.findLast((l) => l.line.trim())?.line : undefined
        return (
          <div key={t.name} data-tool={t.name}>
            <div className="row">
              <b>{label}</b>
              {t.version ? (
                <>
                  <span className="muted" title={t.path ?? undefined}>{t.version}</span>
                  {busy
                    ? <><span className="row muted" role="status"><span className="spinner" />Running…</span><Button small icon="cross" disabled={!job(t.name)} onClick={() => cancel(t.name)}>Cancel</Button></>
                    : <Button small icon="play" aria-label={`Run ${label}`} onClick={() => (trusted.has(root) ? void run(t.name) : setAsk(t.name))}>Run</Button>}
                  {result && <span className="muted">{result.found.length === 0 ? 'Nothing found' : `${result.found.length} reported`}</span>}
                  {r.note && <span className="muted" role="status">{r.note}</span>}
                  {last && <span className="mono muted sec-log">{last}</span>}
                </>
              ) : (
                <>
                  <span className="muted">{t.path ? `found at ${t.path} but does not start. Reinstall it:` : 'optional and not installed. To add it:'}</span>
                  <code className="mono sec-install">{t.install}</code>
                  <Button small kind="ghost" icon="refresh" onClick={check}>Check again</Button>
                </>
              )}
            </div>
            {r.error && <ErrorBox error={r.error.message} detail={r.error.detail} />}
          </div>
        )
      })}
      {ask && (
        <Modal title={`Run ${TOOL_NAMES[ask]} on this project?`} onClose={() => setAsk(undefined)}
          footer={<><Button onClick={() => setAsk(undefined)}>Cancel</Button><Button kind="primary" icon="play" onClick={() => void run(ask)}>Run analyser</Button></>}>
          <p>{TOOL_NAMES[ask]} will execute the project’s build steps: it compiles it as its configuration says, with any compiler named there, and may download one.</p>
          <p>Only run it on a project you trust.</p>
        </Modal>
      )}
    </div>
  )
}
