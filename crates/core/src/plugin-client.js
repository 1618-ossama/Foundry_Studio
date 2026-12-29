function (who) {
  'use strict'
  const waiting = new Map(), listeners = {}
  let next = 0
  addEventListener('message', (e) => {
    const m = e.data
    if (e.source !== parent || !m || m.studio !== 1) return
    if (m.event) {
      if (m.event === 'theme') for (const [k, v] of Object.entries(m.data)) document.documentElement.style.setProperty('--' + k, v)
      for (const f of listeners[m.event] || []) f(m.data)
      return
    }
    const w = waiting.get(m.id)
    if (!w) return
    waiting.delete(m.id)
    if (m.error === undefined) w[0](m.ok)
    else w[1](new Error(m.error))
  })
  const call = (method, params) => new Promise((resolve, reject) => {
    waiting.set(++next, [resolve, reject])
    parent.postMessage({ studio: 1, id: next, method, params }, '*')
  })
  window.studio = Object.freeze({
    version: 1,
    call,
    rpc: (method, params = []) => call('rpc', { method, params }),
    contracts: () => call('contracts'),
    selection: () => call('selection'),
    openPanel: (panel) => call('openPanel', { panel }),
    openTx: (hash) => call('openTx', { hash }),
    send: (tx) => call('send', tx),
    on: (event, f) => { (listeners[event] ||= []).push(f) },
  })
  parent.postMessage({ studio: 1, hello: who }, '*')
}
