// One running view: a sandboxed frame and the bridge to it.
import { useEffect, useMemo, useRef, useState } from 'react'
import { toHex } from 'viem'
import { call, isTauri, type Consent } from '../backend'
import { Button, ErrorBox } from '../components/ui'
import { send } from '../lib/chain'
import { errText } from '../lib/format'
import { get, HOME, openPanel, openTx, shared, toast, useStore } from '../store'
import { createBridge, type BridgeApi, type SendRequest } from './bridge'
import { ConfirmSend } from './ConfirmSend'

// `frame-src` of the embedding page is what stops a view from navigating its frame to a server:
// sandboxing alone does not. The packaged app's own policy says the same; this covers the browser.
const policy = document.createElement('meta')
policy.httpEquiv = 'Content-Security-Policy'
policy.content = `frame-src ${isTauri ? 'studio-view:' : `${location.origin}/plugin-view/`}`
document.head.append(policy)

const TOKENS = ['bg', 'surface', 'raised', 'hover', 'line', 'line-strong', 'text', 'muted', 'faint', 'accent', 'good-text', 'critical-text', 'sans', 'mono']
const theme = () => {
  const css = getComputedStyle(document.documentElement)
  return Object.fromEntries(TOKENS.map((t) => [t, css.getPropertyValue(`--${t}`).trim()]))
}
const selection = () => ({ tx: get().selectedTx, contract: get().selectedContract })
const head = () => { const h = get().head; return h && { number: h.number, hash: h.hash } }

function contracts() {
  const { contracts, labels } = get()
  const used = Object.values(labels).map((l) => shared.of(l)).filter((c) => !!c)
  return {
    contracts: [...new Set([...contracts, ...used])].map((c) => ({ name: c.name, abi: c.abi })),
    labels: Object.entries(labels).map(([address, l]) => ({ address, name: l.name, contract: l.contract ?? null })),
  }
}

interface Asked { tx: SendRequest; url: string | null; done: (from: `0x${string}` | null, consent?: Consent) => void }

export function ViewFrame({ plugin, view, hash, title }: { plugin: string; view: string; hash: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [asked, setAsked] = useState<Asked | null>(null)
  const [stopped, setStopped] = useState(false)
  const [run, setRun] = useState(0)
  const seen = useRef({ loads: 0, hellos: 0, rejected: 0, asked: null as Asked | null })
  const url = useStore((s) => s.node.url)
  const post = (message: unknown) => frame.current?.contentWindow?.postMessage(message, '*') // its origin is opaque

  const api = useMemo<BridgeApi>(() => ({
    rpc: (method, params) => call('plugins.rpc', { id: plugin, method, params }),
    contracts,
    selection,
    openPanel: (panel) => {
      if (!Object.hasOwn(HOME, panel)) throw new Error(`there is no panel "${panel.slice(0, 40)}"`)
      openPanel(panel)
    },
    openTx,
    send: async (tx) => {
      if (!get().node.running || !get().accounts.length) throw new Error('No node with unlocked accounts is connected.')
      if (seen.current.asked) throw new Error('A transaction is already waiting for the user.')
      if (Date.now() - seen.current.rejected < 3000) throw new Error('The user just rejected a transaction. Try again in a moment.')
      // Our own dialog is the one question, also for an attached node.
      let consent: Consent | undefined
      const from = await new Promise<`0x${string}` | null>((done) => {
        const a: Asked = { tx, url: get().node.url, done: (from, c) => { consent = c; done(from) } }
        seen.current.asked = a
        setAsked(a)
      })
      seen.current.asked = null
      setAsked(null)
      if (!from) {
        seen.current.rejected = Date.now()
        throw new Error('The user rejected the transaction.')
      }
      try {
        const r = await send({ from, to: tx.to, data: tx.data, value: toHex(tx.value) }, { consent })
        toast('info', `Sent for ${plugin}: ${r.transactionHash.slice(0, 10)}…`)
        return { hash: r.transactionHash, status: r.status }
      } catch (e) {
        toast('error', errText(e))
        throw e
      }
    },
  }), [plugin])

  useEffect(() => {
    const bridge = createBridge({
      who: { plugin, view },
      frame: () => frame.current?.contentWindow,
      post,
      api,
      onHello: () => {
        seen.current.hellos++
        seen.current.asked?.done(null)
        setStopped(false)
        post({ studio: 1, event: 'theme', data: theme() })
      },
    })
    const listen = (e: MessageEvent) => void bridge(e)
    window.addEventListener('message', listen)
    const off = useStore.subscribe((s, p) => {
      if (s.selectedTx !== p.selectedTx || s.selectedContract !== p.selectedContract) post({ studio: 1, event: 'selection', data: selection() })
      if (s.head?.hash !== p.head?.hash) post({ studio: 1, event: 'head', data: head() })
    })
    return () => {
      window.removeEventListener('message', listen)
      off()
      seen.current.asked?.done(null)
    }
  }, [plugin, view, api, run])
  // What was asked of one node must not be sent to another.
  useEffect(() => { if (asked && asked.url !== url) asked.done(null) }, [asked, url])

  // Every view document greets us. A load without a greeting means the frame shows something else.
  const loaded = () => {
    const n = ++seen.current.loads
    setTimeout(() => { if (n === seen.current.loads && seen.current.hellos < n) setStopped(true) }, 1500)
  }
  const restart = () => { seen.current.loads = seen.current.hellos = 0; setStopped(false); setRun(run + 1) }
  const path = `${plugin}/${view}?h=${hash.slice(0, 16)}`
  return (
    <div className="plg-frame">
      {stopped && <div className="pad"><ErrorBox error="This view is not running. It may have tried to leave its page, which is blocked. Reload it, or disable the plugin in Settings." /><div className="row"><Button small icon="refresh" onClick={restart}>Reload view</Button></div></div>}
      <iframe key={`${path} ${run}`} ref={frame} title={title} sandbox="allow-scripts" referrerPolicy="no-referrer" src={isTauri ? `studio-view://localhost/${path}` : `/plugin-view/${path}`} onLoad={loaded} />
      {asked && <ConfirmSend plugin={plugin} tx={asked.tx} onReject={() => asked.done(null)} onSend={(from, consent) => asked.done(from, consent)} />}
    </div>
  )
}
