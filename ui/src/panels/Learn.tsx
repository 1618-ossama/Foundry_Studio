import { useEffect, useMemo, useRef, useState } from 'react'
import { call } from '../backend'
import { Markdown } from '../components/Markdown'
import { Icon } from '../components/Icon'
import { Badge, Button, cx, Empty, ErrorBox, NeedsNode, Note, Select } from '../components/ui'
import { errText } from '../lib/format'
import { ensureNode } from '../lib/chain'
import type { PluginInfo } from '../plugins/decoders'
import { reloadPlugins, usePlugins } from '../plugins/registry'
import { guard, useStore } from '../store'
import { Prediction } from './learn-common'
import { ContractLab } from './learn-contract'
import { Foundation } from './learn-foundations'
import { Lab } from './learn-labs'
import { LESSONS } from './learn-lessons'
import { Program } from './learn-program'
import { validateLesson, type Lesson, type Results, type Step } from './learn-types'
import { AbiLab, CastLab, Compare, ConsensusLink, ForgeLab, Lifecycle, needsNode } from './learn-widgets'
import './Learn.css'

interface Progress { done: Record<string, number[]>; lesson: string; step: number }
const START: Progress = { done: {}, lesson: LESSONS[0].id, step: 0 }

function pluginLessons(plugins: PluginInfo[]) {
  const lessons: Lesson[] = []
  const problems: string[] = []
  for (const p of plugins) {
    if (p.error) problems.push(`${p.id}: ${p.error}`)
    if (p.state === 'on') (p.lessons ?? []).forEach((raw, i) => {
      try {
        const l = validateLesson(raw)
        const id = `${p.id}:${l.id}`
        if (lessons.some((x) => x.id === id)) throw new Error(`duplicate lesson id "${l.id}"`)
        lessons.push({ ...l, id })
      } catch (e) {
        problems.push(`${p.id}, lesson ${i + 1}: ${errText(e)}`)
      }
    })
  }
  return { lessons, problems, off: plugins.filter((p) => p.state !== 'on' && p.lessons?.length) }
}

export default function Learn() {
  const { plugins, error: unread } = usePlugins()
  const extra = useMemo(() => pluginLessons(plugins ?? []), [plugins])
  const problems = unread ? [unread] : extra.problems
  const [progress, setProgress] = useState<Progress>()
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let stale = false
    void call<Progress | null>('store.get', { key: 'learn-progress' }).catch(() => null).then((p) => !stale && setProgress({ ...START, ...p }))
    void reloadPlugins()
    return () => void (stale = true)
  }, [])

  const update = (f: (p: Progress) => Progress) => setProgress((p) => p && f(p))
  const saved = useRef(false)
  useEffect(() => {
    if (!progress) return
    if (saved.current) void guard(() => call('store.set', { key: 'learn-progress', value: progress }))
    saved.current = true
  }, [progress])

  const lessons = [...LESSONS, ...extra.lessons]
  const lesson = lessons.find((l) => l.id === progress?.lesson) ?? LESSONS[0]
  const index = Math.min(progress?.step ?? 0, lesson.steps.length - 1)
  useEffect(() => void scroller.current?.scrollTo(0, 0), [lesson.id, index])
  if (!progress) return <Empty title="Loading experiments…" />

  const go = (id: string, step = 0) => update((p) => ({ ...p, lesson: id, step }))
  const mark = (id: string, step: number) => update((p) => (p.done[id]?.includes(step) ? p : { ...p, done: { ...p.done, [id]: [...(p.done[id] ?? []), step] } }))
  const finished = (l: Lesson) => l.steps.filter((_, i) => progress.done[l.id]?.includes(i)).length
  const at = lessons.indexOf(lesson)
  const next = () => {
    mark(lesson.id, index)
    if (index < lesson.steps.length - 1) go(lesson.id, index + 1)
    else if (lessons[at + 1]) go(lessons[at + 1].id)
  }
  const previous = () => (index > 0 ? go(lesson.id, index - 1) : go(lessons[at - 1].id, lessons[at - 1].steps.length - 1))
  const topics = [...new Set(lessons.map((l) => l.topic))]

  return (
    <div className="learn-root">
      <nav className="learn-nav" aria-label="Lessons">
        {topics.map((t) => (
          <div key={t}>
            <h3>{t}</h3>
            {lessons.filter((l) => l.topic === t).map((l) => (
              <button key={l.id} type="button" aria-current={l.id === lesson.id} onClick={() => go(l.id)}>
                <span>{l.title}</span>
                <small>{finished(l) === l.steps.length ? <><Icon name="check" size={11} /> done</> : `${finished(l)}/${l.steps.length}`}</small>
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div className="learn-main" ref={scroller}>
        <div className="learn-picker">
          <Select aria-label="Lesson" value={lesson.id} onValue={(id) => go(id)} options={lessons.map((l) => ({ value: l.id, label: `${l.topic}: ${l.title} (${finished(l)}/${l.steps.length})` }))} />
        </div>
        {problems.length > 0 && <ErrorBox error={`Some plugin content could not be loaded. Fix the plugin.json and reopen this panel.`} detail={problems.join('\n')} />}
        {extra.off.length > 0 && <p className="muted">{extra.off.map((p) => p.name || p.id).join(', ')} {extra.off.length === 1 ? 'has' : 'have'} lessons that are not shown, because the plugin is not enabled. Enable it in Settings.</p>}
        <header className="learn-head">
          <h2>{lesson.title}</h2>
          {lesson.id.includes(':') && <Badge>Plugin</Badge>}
          <p className="muted">{lesson.summary}</p>
          <ol className="learn-steps">
            {lesson.steps.map((s, i) => (
              <li key={i}>
                <button type="button" aria-current={i === index ? 'step' : undefined} onClick={() => go(lesson.id, i)}>
                  {progress.done[lesson.id]?.includes(i) ? <Icon name="check" size={11} /> : <span>{i + 1}</span>}{s.title}
                </button>
              </li>
            ))}
          </ol>
        </header>
        <StepView key={`${lesson.id}/${index}`} step={lesson.steps[index]} onRan={() => mark(lesson.id, index)} />
        <footer className="learn-foot">
          <Button icon="stepBack" disabled={at === 0 && index === 0} onClick={previous}>Previous</Button>
          <Button disabled={at === lessons.length - 1 && index === lesson.steps.length - 1} onClick={next}>Next</Button>
          <Button kind="ghost" onClick={() => mark(lesson.id, index)}>Mark step done</Button>
        </footer>
      </div>
    </div>
  )
}

function StepView({ step, onRan }: { step: Step; onRan: () => void }) {
  const [results, setResults] = useState<Results>()
  const running = useStore((s) => s.node.running)
  const url = useStore((s) => s.node.url)
  const ready = useStore((s) => s.accounts.length > 0)
  const w = step.widget
  const onResult = (r: Results) => {
    setResults(r)
    // The ABI encoder runs as soon as it appears, so it does not count as the learner's run.
    if (w?.kind !== 'abi') onRan()
  }
  return (
    <div className={cx('learn-step', w && 'two')}>
      <div className="stack">
        <h3>{step.title}</h3>
        <Markdown text={step.text} />
        {step.check && <Prediction check={step.check} results={results} />}
      </div>
      {w && (
        <div className="learn-widget" key={url ?? ''}>
          {needsNode(w) && !running ? <NeedsNode why="This experiment executes on a local Anvil chain." onStart={ensureNode} />
            : needsNode(w) && !ready ? <Note>Waiting for the node's unlocked accounts. A remote endpoint without them cannot run this experiment.</Note>
            : w.kind === 'program' ? <Program widget={w} onResult={onResult} />
            : w.kind === 'contract' ? <ContractLab widget={w} onResult={onResult} />
            : w.kind === 'compare' ? <Compare widget={w} onResult={onResult} />
            : w.kind === 'abi' ? <AbiLab widget={w} onResult={onResult} />
            : w.kind === 'cast' ? <CastLab widget={w} onResult={onResult} />
            : w.kind === 'forge' ? <ForgeLab widget={w} onResult={onResult} />
            : w.kind === 'lifecycle' ? <Lifecycle widget={w} onResult={onResult} />
            : w.kind === 'lab' ? <Lab widget={w} onResult={onResult} />
            : w.kind === 'foundation' ? <Foundation widget={w} onResult={onResult} />
            : <ConsensusLink />}
        </div>
      )}
    </div>
  )
}
