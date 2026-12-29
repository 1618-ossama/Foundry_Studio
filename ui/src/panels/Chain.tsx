import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { call } from '../backend'
import { Icon } from '../components/Icon'
import { Button, cx, Empty, ErrorBox, NeedsNode, Tabs } from '../components/ui'
import { int, short } from '../lib/format'
import { useStore } from '../store'
import { useBlocks } from './chain-blocks'
import { BlockDetail } from './chain-detail'
import { Accounts, Search } from './chain-lookup'
import './Chain.css'

type Tab = 'chain' | 'accounts' | 'search'
const PAGE = 30

export default function Chain() {
  const running = useStore((s) => s.node.running)
  const [tab, setTab] = useState<Tab>('chain')
  if (!running) return <NeedsNode why="Start a local chain to watch blocks being produced." onStart={() => call('anvil.start', {})} />
  return (
    <div className="fill">
      <Tabs value={tab} onValue={setTab} tabs={[{ id: 'chain', label: 'Chain' }, { id: 'accounts', label: 'Accounts' }, { id: 'search', label: 'Search' }]} />
      {/* The chain stays mounted so its history and selection survive tab changes. */}
      <div className="grow" hidden={tab !== 'chain'}><Blocks /></div>
      {tab !== 'chain' && <div className="grow">{tab === 'accounts' ? <Accounts /> : <Search />}</div>}
    </div>
  )
}

function Blocks() {
  const [limit, setLimit] = useState(PAGE)
  const [selected, setSelected] = useState<number | null>(null)
  const { blocks, error, reorged, retry } = useBlocks(limit)
  const strip = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const tip = blocks[blocks.length - 1]

  useLayoutEffect(() => {
    const el = strip.current
    if (el && follow.current) el.scrollLeft = el.scrollWidth
  }, [tip?.hash, blocks.length])
  useEffect(() => {
    const el = strip.current
    if (!el) return
    const o = new ResizeObserver(() => follow.current && (el.scrollLeft = el.scrollWidth))
    o.observe(el)
    return () => o.disconnect()
  }, [!!tip])

  if (!tip) return error ? <div className="pad"><ErrorBox error={`Could not read blocks: ${error}`} /><div><Button icon="refresh" onClick={retry}>Try again</Button></div></div> : <Empty title="Reading blocks…" />
  const found = selected === null ? -1 : blocks.findIndex((b) => Number(b.number) === selected)
  const at = found < 0 ? blocks.length - 1 : found
  const block = blocks[at]
  const select = (i: number) => setSelected(i === blocks.length - 1 ? null : Number(blocks[i].number))
  const oldest = Number(blocks[0].number)

  return (
    <div className="chain-view">
      {error && <ErrorBox error={`Blocks may be out of date: ${error}`} />}
      <div className="chain-strip" ref={strip} onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollWidth - el.scrollLeft - el.clientWidth < 24 }}>
        {oldest > 0 && <Button small className="chain-older" onClick={() => { follow.current = false; setLimit((l) => l + PAGE) }}>Load older</Button>}
        {blocks.map((b, i) => {
          const fill = Number(b.gasUsed) / Number(b.gasLimit)
          const moved = reorged.has(b.hash)
          return (
            <Fragment key={b.hash}>
              {i > 0 && <span className={cx('chain-link', b.parentHash !== blocks[i - 1].hash && 'broken')} title={`parentHash ${short(b.parentHash)}`} aria-hidden />}
              <button type="button" className={cx('chain-block', i === at && 'on', i === at - 1 && 'parent', moved && 'moved')} aria-pressed={i === at} onClick={() => select(i)}
                title={`Block ${Number(b.number)}\n${b.hash}\nGas ${int(b.gasUsed)} of ${int(b.gasLimit)}`}>
                <span className="chain-top"><b>#{int(b.number)}</b><span>{b.transactions.length} tx</span></span>
                <span className="chain-gas" aria-label={`${(fill * 100).toFixed(2)}% of gas limit used`}><i style={{ width: fill ? `max(3px, ${Math.min(1, fill) * 100}%)` : 0 }} /></span>
                <span className="chain-hash">{moved ? <><Icon name="warning" size={11} />reorganised</> : short(b.hash)}</span>
              </button>
            </Fragment>
          )
        })}
      </div>
      <div className="chain-body">
        {selected !== null && <div className="row chain-pinned"><span className="muted">Pinned to block {int(block.number)}.</span><Button small kind="ghost" onClick={() => { setSelected(null); follow.current = true; strip.current!.scrollLeft = strip.current!.scrollWidth }}>Follow latest</Button></div>}
        <BlockDetail block={block} parent={blocks[at - 1]} onParent={blocks[at - 1] ? () => select(at - 1) : undefined} />
      </div>
    </div>
  )
}
