import { useEffect, useState } from 'react'
import { call } from '../backend'
import { Meter } from '../components/charts'
import { Code } from '../components/Code'
import { Button, Check, Empty, ErrorBox, Split, Stat, Stats, Toolbar } from '../components/ui'
import { errText, int } from '../lib/format'
import { openFile, openPanel, useStore } from '../store'
import { declarationLine, explainArms, isSupport, leastCovered, nextOf, nextUncovered, partlyCovered, pct, ratios, share, type CoverageRun, type FileCoverage, type Ratio } from './cov-model'
import { saveReport } from './report'
import './Coverage.css'

export default function Coverage() {
  const project = useStore((s) => s.project)
  if (!project) {
    return <Empty icon="beaker" title="No project open"><p>Coverage is measured by running a project's tests.</p><Button kind="primary" icon="folderOpen" onClick={() => openPanel('home', 'develop')}>Open a project</Button></Empty>
  }
  return <CoverageView key={project.root} testDir={project.test} />
}

const tone = (r: Ratio) => (share(r) >= 0.9 ? 'good' : share(r) >= 0.5 ? 'warning' : 'critical')

function CoverageView({ testDir }: { testDir: string }) {
  const [result, setResult] = useState<CoverageRun>()
  const files = result?.files
  const [error, setError] = useState<{ message: string; detail?: string }>()
  const [busy, setBusy] = useState(false)
  const [support, setSupport] = useState(false)
  const [selected, setSelected] = useState('')

  const measure = async () => {
    setBusy(true)
    setError(undefined)
    try {
      setResult(await call<CoverageRun>('forge.coverage', {}))
    } catch (e) {
      setError({ message: `${errText(e)}. Make sure the project builds and has tests, then measure again. A "stack too deep" error means the contracts need the optimizer, which coverage turns off.`, detail: (e as { detail?: string }).detail })
    } finally {
      setBusy(false)
    }
  }
  const visible = leastCovered((files ?? []).filter((f) => support || !isSupport(f.file, testDir)))
  const total = ratios(visible)
  const file = visible.find((f) => f.file === selected)

  const summary = (
    <div className="pad">
      {error && <ErrorBox error={error.message} detail={error.detail} />}
      {busy && <div className="row muted" role="status"><span className="spinner" />Running tests with coverage…</div>}
      {!files && !busy && <Empty icon="beaker" title="Not measured yet"><p>Runs <code>forge coverage</code> and shows which lines, functions and branches your tests reach.</p></Empty>}
      {files && !visible.length && <Empty title="No source files covered"><p>Add contracts under the source folder and tests that call them, or show tests and scripts.</p></Empty>}
      {visible.length > 0 && (
        <>
          <Stats>
            {(['lines', 'functions', 'branches'] as const).map((k) => (
              <Stat key={k} label={`${k[0].toUpperCase()}${k.slice(1)} covered`} value={pct(total[k])} sub={`${int(total[k].hit)} of ${int(total[k].total)}`} />
            ))}
          </Stats>
          <div className="cov-scroll">
            <table className="table">
              <thead><tr><th>File, least covered first</th><th>Lines</th><th className="num">Functions</th><th className="num">Branches</th></tr></thead>
              <tbody>
                {visible.map((f) => {
                  const r = ratios([f])
                  return (
                    <tr key={f.file} className={f.file === selected ? 'clickable on' : 'clickable'} onClick={() => setSelected(f.file)}>
                      <td><button type="button" className="cov-file mono" aria-pressed={f.file === selected}>{f.file}</button></td>
                      <td className="cov-lines"><div><Meter value={share(r.lines)} tone={tone(r.lines)} label={`Line coverage of ${f.file}`} /><span>{pct(r.lines)}</span></div></td>
                      <td className="num">{r.functions.hit}/{r.functions.total}</td>
                      <td className="num">{r.branches.total ? `${r.branches.hit}/${r.branches.total}` : <span className="muted">none</span>}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )

  return (
    <div className="fill">
      <Toolbar>
        <Button kind="primary" icon="play" disabled={busy} onClick={measure}>Measure coverage</Button>
        <Button icon="save" disabled={busy || !result} title="Save forge's lcov in reports/" onClick={() => void saveReport('coverage', result!.lcov)}>Save…</Button>
        <Check checked={support} onValue={setSupport}>Show tests and scripts</Check>
        <span className="muted">Coverage turns the optimizer off, so gas and bytecode differ from a normal build.</span>
      </Toolbar>
      <div className="grow">{file ? <Split vertical size={45}>{[summary, <Source key={file.file} file={file} />]}</Split> : summary}</div>
    </div>
  )
}

function Source({ file }: { file: FileCoverage }) {
  const fsVersion = useStore((s) => s.fsVersion)
  const [source, setSource] = useState<string>()
  const [error, setError] = useState<string>()
  const [line, setLine] = useState<number>()
  useEffect(() => {
    let live = true
    call<string>('project.read', { path: file.file }).then(
      (s) => live && (setSource(s), setError(undefined)),
      (e) => live && setError(`${errText(e)}. Measure coverage again if the file was moved.`),
    )
    return () => { live = false }
  }, [file.file, fsVersion])
  const hits = new Map(file.lines)
  const missed = file.lines.filter(([, h]) => h === 0).length
  const uncovered = file.functions.filter((f) => !f.hits)
  const partly = partlyCovered(file)
  const lines = source?.split('\n') ?? []
  const why = new Map(partly.map((n) => [n, explainArms(file.arms ?? [], n, lines[n - 1] ?? '')]))
  return (
    <div className="fill">
      <Toolbar>
        <strong className="mono cov-name">{file.file}</strong>
        <span className="spacer" />
        <Button small icon="stepFwd" disabled={!missed || !source} onClick={() => setLine(nextUncovered(file.lines, line))}>Next uncovered line ({missed})</Button>
        <Button small icon="stepFwd" disabled={!partly.length || !source} onClick={() => setLine(nextOf(partly, line))}>Next partly covered line ({partly.length})</Button>
        <Button small icon="edit" onClick={() => openFile(file.file, line ?? 1)}>Open in editor</Button>
      </Toolbar>
      {uncovered.length > 0 && (
        <div className="cov-uncovered">
          <span className="muted">Uncovered functions</span>
          {uncovered.map((f) => <button key={f.name} type="button" className="cov-fn mono" onClick={() => source && setLine(declarationLine(source, f.name))}>{f.name}</button>)}
        </div>
      )}
      {!!file.branches && <div className="cov-note muted">◐ marks a line that ran, but not every way. Forge reports no branches for loops, switch, assert, &amp;&amp; or ||, and does not say when an if without else was never false.</div>}
      <div className="cov-why" role="status">{line && why.get(line) ? <><b>Line {line}:</b> {why.get(line)}</> : null}</div>
      <div className="grow">
        {error ? <div className="pad"><ErrorBox error={error} /></div> : source === undefined ? <Empty title="Loading…" /> : (
          <Code source={source} active={line ? { start: line, end: line } : undefined} onLine={setLine} lineTitle={(n) => why.get(n)}
            gutter={(n) => (hits.has(n) ? `${why.has(n) ? '◐ ' : ''}${hits.get(n)}×` : undefined)}
            lineClass={(n) => (why.has(n) ? 'partial' : hits.has(n) ? (hits.get(n) ? 'hit' : 'miss') : undefined)} />
        )}
      </div>
    </div>
  )
}
