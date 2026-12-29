import { useState } from 'react'
import { Button, Empty, ErrorBox, Select } from '../components/ui'
import { Access } from '../plugins/Access'
import { ViewFrame } from '../plugins/Frame'
import { reloadPlugins, usePlugins } from '../plugins/registry'
import { openPanel } from '../store'
import './PluginViews.css'

/** Views the user has started since the app was opened. One that hangs the page must not do so again by itself. */
const started = new Set<string>()

export default function PluginViews() {
  const { plugins, error } = usePlugins()
  const [chosen, setChosen] = useState('')
  const [run, setRun] = useState(0)
  const views = (plugins ?? []).flatMap((p) => p.views.map((v) => ({ key: `${p.id}/${v.id}`, plugin: p, view: v })))
  const at = views.find((v) => v.key === chosen) ?? views.find((v) => v.plugin.state === 'on') ?? views[0]
  const reload = async () => { await reloadPlugins(); setRun((n) => n + 1) }

  if (!plugins) return error ? <div className="pad"><ErrorBox error={error} /><Button icon="refresh" onClick={reload}>Try again</Button></div> : <Empty title="Loading plugins…" />
  if (!at) {
    return (
      <Empty icon="layers" title="No plugin views">
        <p>A plugin can add panels of its own. Put its folder in the plugins directory shown in Settings, then press Reload.</p>
        <div className="row"><Button onClick={() => openPanel('settings')}>Open Settings</Button><Button icon="refresh" onClick={reload}>Reload</Button></div>
      </Empty>
    )
  }
  const { plugin, view } = at, id = `${at.key} ${plugin.hash}`
  return (
    <div className="fill">
      <div className="toolbar plg-bar">
        <Select aria-label="Plugin view" value={at.key} onValue={setChosen} options={views.map((v) => ({ value: v.key, label: `${v.view.title} — ${v.plugin.name || v.plugin.id}` }))} />
        <Button small icon="refresh" onClick={reload}>Reload</Button>
        <span className="spacer" />
        <Access plugin={plugin} />
      </div>
      <div className="grow">
        {plugin.view_error || !plugin.hash ? (
          <div className="pad"><ErrorBox error={`${plugin.view_error}. Fix the plugin in ${plugin.id}, then press Reload.`} /></div>
        ) : plugin.state !== 'on' ? (
          <Empty icon="layers" title={plugin.state === 'changed' ? 'This plugin changed since you enabled it' : 'This view is not enabled'}>
            <p>{view.title} is code from the plugin {plugin.id}. Read what it may do before you turn it on.</p>
            <Access plugin={plugin} again />
          </Empty>
        ) : !started.has(id) ? (
          <Empty icon="layers" title={view.title}>
            <p>This view is code from the plugin {plugin.id}. If one hangs, the whole window hangs with it, so none starts by itself.</p>
            <Button kind="primary" icon="play" onClick={() => { started.add(id); setRun((n) => n + 1) }}>Start this view</Button>
          </Empty>
        ) : (
          <ViewFrame key={`${id} ${run}`} plugin={plugin.id} view={view.id} hash={plugin.hash} title={view.title} />
        )}
      </div>
    </div>
  )
}
