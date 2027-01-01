// The marks beside tests that run and debug them, and the same as commands of the editor.
import { useEffect, useMemo, useRef } from 'react'
import { debug, guard, toast, useStore } from '../store'
import { monaco } from './editor-monaco'
import type { Tab } from './editor-state'
import { findTests, outcomeOf, outcomes, type Outcome, type TestContract, type TestFunction } from './editor-tests'
import { formOpts, isBusy, runFile, useTests } from './tests-state'
import { again, escapeGlob, escapeRegex } from './tests-model'

type Editor = monaco.editor.IStandaloneCodeEditor
type Lane = monaco.editor.GlyphMarginLane

const ICON = { Success: 'pass edt-passed', Failure: 'error edt-failed', Skipped: 'circle-slash', Nothing: 'warning edt-nothing' }
const SAID = { Success: 'Passed', Failure: 'Failed', Skipped: 'Skipped' }

function marks(contracts: TestContract[], found: Map<string, Outcome>, busy: boolean): monaco.editor.IModelDeltaDecoration[] {
  const mark = (line: number, lane: Lane, icon: string, tip: string): monaco.editor.IModelDeltaDecoration => ({
    range: new monaco.Range(line, 1, line, 1),
    options: {
      glyphMargin: { position: lane },
      glyphMarginClassName: `codicon codicon-${icon} edt-mark${busy ? ' edt-off' : ''}`,
      glyphMarginHoverMessage: { value: busy ? 'Tests are running' : tip.replace(/[\\`*_{}[\]<>()#!|]/g, '\\$&') },
      stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
    },
  })
  const { Left, Right } = monaco.editor.GlyphMarginLane
  return contracts.flatMap((c) => {
    const known = c.tests.map((t) => outcomeOf(found, c.name, t.name)), all = known.map((o) => o?.status), empty = known.some((o) => o?.nothing)
    const whole = all.includes('Failure') ? 'Failure' : all.every((s) => s === 'Success') ? 'Success' : undefined
    const said = !whole ? '' : whole === 'Success' && empty ? 'Passed, but not everything was tested. ' : `${SAID[whole]}. `
    return [
      mark(c.line, Left, whole ? ICON[whole === 'Success' && empty ? 'Nothing' : whole] : 'run-all', `${said}Run all tests of ${c.name}`),
      ...c.tests.flatMap((t) => {
        const o = outcomeOf(found, c.name, t.name)
        const said = o ? o.nothing ? `Passed. ${o.nothing} ` : `${SAID[o.status]}${o.reason ? `: ${o.reason}` : ''}. ` : ''
        return [
          mark(t.line, Left, o ? ICON[o.nothing ? 'Nothing' : o.status] : 'play', `${said}Run ${t.name} (Ctrl+Enter)`),
          mark(t.line, Right, 'bug', `Debug ${t.name} (Ctrl+Shift+Enter)`),
        ]
      }),
    ]
  })
}

/** `saved` writes the file first and tells whether it could; `built` follows a run that had to. */
export function useTestMarks(editor: { current: Editor | null }, tab: Tab | undefined, saved: (t: Tab) => Promise<boolean>, built: (t: Tab) => void) {
  const runs = useStore((s) => s.runs)
  const busy = useTests(isBusy)
  const path = tab?.path.endsWith('.t.sol') ? tab.path : null
  const found = useMemo(() => (path ? outcomes(runs, path) : new Map<string, Outcome>()), [runs, path])

  const act = async (how: 'run' | 'debug', contract: TestContract, test?: TestFunction) => {
    if (!tab || !path || isBusy(useTests.getState())) return
    if (!(await saved(tab))) return
    const only = { matchContract: `^${escapeRegex(contract.name)}$`, matchTest: test && `^${escapeRegex(test.name)}\\(` }
    if (how === 'run') {
      await runFile(path, only, test ? `${contract.name}.${test.name}` : contract.name)
      built(tab)
    } else if (test) {
      // What has been run is repeated with its inputs.
      const o = outcomeOf(found, contract.name, test.name)
      debug({ kind: 'test', name: `${test.name}()`, labels: {}, opts: o ? again(o.test, o.opts) : { ...formOpts(useTests.getState().form), ...only, matchPath: escapeGlob(path) } })
    }
  }
  const now = useRef(act)
  now.current = act

  useEffect(() => {
    const e = editor.current!
    const isTest = e.createContextKey<boolean>('studioTestFile', false)
    const judge = () => isTest.set(!!e.getModel()?.uri.path.endsWith('.t.sol'))
    judge()
    const atCursor = (how: 'run' | 'debug') => {
      const line = e.getPosition()!.lineNumber
      const contract = findTests(e.getModel()!.getValue()).find((c) => line >= c.line && line <= c.endLine)
      const test = contract?.tests.find((t) => line >= t.line && line <= t.endLine)
      if (contract && test) void guard(() => now.current(how, contract, test))
      else toast('note', 'No test here: put the cursor in a test function.', undefined, undefined, 'test-at-cursor')
    }
    const command = (id: string, label: string, keys: number, order: number, how: 'run' | 'debug') => e.addAction({
      id, label, keybindings: [keys], precondition: 'studioTestFile', keybindingContext: 'studioTestFile && !suggestWidgetVisible',
      contextMenuGroupId: 'navigation', contextMenuOrder: order, run: () => atCursor(how),
    })
    const all = [
      command('studio.runTest', 'Run test at cursor', monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, 0.1, 'run'),
      command('studio.debugTest', 'Debug test at cursor', monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, 0.2, 'debug'),
      e.onDidChangeModel(judge),
      e.onMouseDown((m) => {
        if (m.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !m.event.leftButton || !isTest.get()) return
        const line = m.target.position.lineNumber
        const debugging = m.target.detail.glyphMarginLane === monaco.editor.GlyphMarginLane.Right
        for (const c of findTests(e.getModel()!.getValue())) {
          const test = c.tests.find((t) => t.line === line)
          if (test) return void guard(() => now.current(debugging ? 'debug' : 'run', c, test))
          if (c.line === line && !debugging) return void guard(() => now.current('run', c))
        }
      }),
    ]
    return () => all.forEach((d) => d.dispose())
  }, [editor])

  const model = path ? tab!.model : null
  useEffect(() => {
    if (!model) return
    const e = editor.current!
    e.updateOptions({ glyphMargin: true })
    const shown = e.createDecorationsCollection()
    const draw = () => shown.set(marks(findTests(model.getValue()), found, busy))
    draw()
    const sub = model.onDidChangeContent(draw)
    return () => {
      sub.dispose()
      shown.clear()
      e.updateOptions({ glyphMargin: false })
    }
  }, [editor, model, found, busy])
}
