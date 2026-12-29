import { useEffect, useState } from 'react'
import { Badge, Button, Empty, ErrorBox, Spacer, Tabs, Toolbar } from '../components/ui'
import { errText, int, short } from '../lib/format'
import { openTx, useChainState } from '../store'
import { FlashTab } from './defi-flash'
import { name, refresh, setUp, useDefi } from './defi-lab'
import { LendingTab } from './defi-lending'
import { MapTab } from './defi-map'
import { RangeTab } from './defi-range'
import { StableTab } from './defi-stable'
import { SwapTab } from './defi-swap'
import { VaultTab } from './defi-vault'
import './Defi.css'

type Tab = 'map' | 'swap' | 'lending' | 'flash' | 'vault' | 'range' | 'stable' | 'activity'
const TABS: { id: Tab; label: string }[] = [
  { id: 'map', label: 'Map' }, { id: 'swap', label: 'Swap (AMM)' }, { id: 'lending', label: 'Lending' }, { id: 'flash', label: 'Flash loan' },
  { id: 'vault', label: 'Vault' }, { id: 'range', label: 'Ranges' }, { id: 'stable', label: 'Stable swap' }, { id: 'activity', label: 'Activity' },
]
/** Kept mounted once shown, so inputs and results survive switching tabs. */
const KEPT = { swap: SwapTab, lending: LendingTab, flash: FlashTab, vault: VaultTab, range: RangeTab, stable: StableTab }

function Activity() {
  const activity = useDefi((s) => s.activity)
  if (!activity.length) return <Empty title="No transactions yet">Swap, lend or run a scenario and every transaction shows up here.</Empty>
  return (
    <div className="pad">
      <p className="muted">Newest first. Select a row to open the transaction. Sandwich simulations are rolled back, so they are not listed.</p>
      <table className="table defi-activity">
        <thead><tr><th className="num">Block</th><th>Action and decoded events</th></tr></thead>
        <tbody>
          {[...activity].reverse().map((a) => (
            <tr key={a.hash} className="clickable" tabIndex={0} onClick={() => openTx(a.hash)} onKeyDown={(e) => e.key === 'Enter' && openTx(a.hash)}>
              <td className="num">{int(a.block)}</td>
              <td>
                <strong>{a.label}</strong> <span className="mono muted">{short(a.hash)} from {name(a.from)}</span>
                {a.events.map((e, i) => <div key={i} className="mono defi-event">{e}</div>)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function Defi() {
  const [tab, setTab] = useState<Tab>('map')
  const [seen, setSeen] = useState(() => new Set<Tab>())
  const show = (t: Tab) => {
    setTab(t)
    setSeen((s) => new Set(s).add(t))
  }
  const { lab, lost, data, busy } = useDefi()
  // The first history point is written when setup has finished funding everything.
  const ready = useDefi((s) => s.history.length > 0)
  const chain = useChainState()
  const [failed, setFailed] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    refresh().then(() => live && setFailed(null), (e) => live && setFailed(errText(e)))
    return () => { live = false }
  }, [chain, lab])

  const start = async () => {
    setFailed(null)
    try {
      await setUp()
    } catch (e) {
      setFailed(errText(e))
    }
  }

  if (!lab || !data || !ready)
    return (
      <div className="fill">
        {failed && <div className="pad"><ErrorBox error={failed} /></div>}
        <Empty icon="flask" title={busy ?? (lost ? 'The node was reset' : 'DeFi lab is not set up')}>
          <p>
            {lost
              ? 'The lab contracts are no longer on the chain (the node restarted, or was reverted to before they existed). Set the lab up again.'
              : 'Deploys two tokens, a constant-product pool, a price oracle and a lending market to your local node (starting Anvil if needed), and funds five accounts. Every action afterwards is a real transaction.'}
          </p>
          <Button kind="primary" icon="play" disabled={!!busy} onClick={start}>Set up lab</Button>
        </Empty>
      </div>
    )

  return (
    <div className="fill">
      <Toolbar>
        <Tabs<Tab> value={tab} onValue={show} tabs={TABS} />
        <Spacer />
        <span aria-live="polite">{busy && <Badge tone="info">{busy}…</Badge>}</span>
        <Button small kind="ghost" icon="refresh" disabled={!!busy} onClick={start}>Redeploy lab</Button>
      </Toolbar>
      {failed && <div className="pad"><ErrorBox error={failed} /></div>}
      <div className="grow">
        {tab === 'map' && <MapTab />}
        {TABS.map(({ id }) => {
          const Kept = id in KEPT && seen.has(id) && KEPT[id as keyof typeof KEPT]
          return Kept && <div key={id} hidden={tab !== id}><Kept /></div>
        })}
        {tab === 'activity' && <Activity />}
      </div>
    </div>
  )
}
