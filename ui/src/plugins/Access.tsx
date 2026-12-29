// Turning a plugin on and off, with what it adds and what that allows spelled out first.
import { useState } from 'react'
import { call } from '../backend'
import { Badge, Button, Modal, Note } from '../components/ui'
import { short } from '../lib/format'
import type { PluginInfo } from './decoders'
import { reloadPlugins } from './registry'

/** `again` is for a second copy on the same screen, which leaves out what the first already says. */
export function Access({ plugin, again }: { plugin: PluginInfo; again?: boolean }) {
  const [asking, setAsking] = useState(false)
  const enable = async () => {
    setAsking(false)
    try {
      await call('plugins.enable', { id: plugin.id, hash: plugin.hash })
    } finally {
      await reloadPlugins()
    }
  }
  const disable = async () => {
    await call('plugins.disable', { id: plugin.id })
    await reloadPlugins()
  }
  if (!plugin.hash) return null
  const { commands, lessons, decoders, view_error } = plugin
  const views = view_error ? [] : plugin.views
  return (
    <div className="row">
      {plugin.state === 'on' ? (
        <><Badge tone="good">Enabled</Badge><Button small onClick={disable}>Disable</Button></>
      ) : (
        <>
          {plugin.state === 'changed' ? <Badge tone="warning">Changed since you enabled it</Badge> : <Badge>Off</Badge>}
          <Button small onClick={() => setAsking(true)}>Enable…</Button>
        </>
      )}
      {!again && plugin.views.length > 0 && <Badge tone="warning">Views are experimental</Badge>}
      {asking && (
        <Modal title={`Enable ${plugin.name || plugin.id}?`} onClose={() => setAsking(false)} footer={<><Button autoFocus onClick={() => setAsking(false)}>Cancel</Button><Button kind="primary" onClick={enable}>Enable plugin</Button></>}>
          <p>From the folder <code className="mono">{plugin.id}</code>. It adds:</p>
          <ul className="plg-adds">
            {commands.map((c, i) => <li key={`c${i}`}>A command you can run: {c.title}<code>{[c.tool, ...c.args].join(' ')}</code></li>)}
            {lessons.length > 0 && <li>{lessons.length === 1 ? 'A lesson' : `${lessons.length} lessons`}, whose steps can run cast and forge when you press their button</li>}
            {decoders.length > 0 && <li>Names for what you see in transactions, marked <i>plugin</i>: {decoders.map((d) => `${d.name}${d.addresses.length ? ` (${d.addresses.slice(0, 3).map((a) => short(a)).join(', ')}${d.addresses.length > 3 ? ', …' : ''})` : ''}`).join(', ')}</li>}
            {views.length > 0 && <li>Code of its own: {views.map((v) => `${v.title} (${v.file})`).join(', ')}</li>}
            {!commands.length && !lessons.length && !decoders.length && !views.length && <li>Nothing</li>}
          </ul>
          {views.length > 0 && (
            <>
              <p>Plugin views are experimental. That code runs in a closed frame and can:</p>
              <ul>
                <li>read the connected node: balances, code, storage, blocks, transactions, logs and simulated calls</li>
                <li>see your account addresses, address labels, contract ABIs and what you have selected</li>
                <li>open panels, and ask to send a transaction, which you confirm or reject each time</li>
              </ul>
              <p>It is given no access to files, programs or this window, and its page may not load anything from the network.</p>
            </>
          )}
          <Note tone="warning">{views.length > 0 && 'The frame limits what a view can do, but it is not proof against a determined author. '}{commands.length > 0 && 'A command runs with your rights, like one you type yourself. '}Enable only plugins whose source you trust. Changing the files turns the plugin off again.</Note>
        </Modal>
      )}
    </div>
  )
}
