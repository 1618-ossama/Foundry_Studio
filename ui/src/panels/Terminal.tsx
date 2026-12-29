import { useState } from 'react'
import { Button, cx, Empty, Spacer, Toolbar } from '../components/ui'
import { useStore } from '../store'
import { TermView } from './term-view'
import './Terminal.css'

interface Shell { n: number; run: number; home?: boolean }

export default function TerminalPanel() {
  const [shells, setShells] = useState<Shell[]>([{ n: 1, run: 0 }])
  const [active, setActive] = useState(1)
  const [next, setNext] = useState(2)
  const node = useStore((s) => (s.node.running ? s.node.url : null))

  const add = () => {
    setShells((s) => [...s, { n: next, run: 0 }])
    setActive(next)
    setNext(next + 1)
  }
  const restart = (n: number, home?: boolean) => setShells((all) => all.map((x) => (x.n === n ? { n, run: x.run + 1, home: home ?? x.home } : x)))
  const close = (n: number) => {
    const i = shells.findIndex((s) => s.n === n)
    const rest = shells.filter((s) => s.n !== n)
    setShells(rest)
    if (active === n) setActive(rest[Math.min(i, rest.length - 1)]?.n ?? 0)
  }

  return (
    <div className="fill">
      <Toolbar>
        <div className="shell-tabs" role="tablist">
          {shells.map((s) => (
            <span key={s.n} className={cx('shell-tab', s.n === active && 'on')}>
              <button type="button" role="tab" aria-selected={s.n === active} onClick={() => setActive(s.n)}>Shell {s.n}{s.home && ' (home)'}</button>
              <Button small kind="ghost" icon="cross" aria-label={`Close shell ${s.n}`} title="Close" onClick={() => close(s.n)} />
            </span>
          ))}
        </div>
        <Button small icon="plus" onClick={add}>New shell</Button>
        <Spacer />
        {node && <span className="muted shell-note" title="Shells opened while a node is running have ETH_RPC_URL set">ETH_RPC_URL in new shells: {node}</span>}
      </Toolbar>
      <div className="shell-stage">
        {shells.map((s) => (
          <div key={s.n} className="shell-pane" hidden={s.n !== active}>
            <TermView key={s.run} kind="shell" label={`Shell ${s.n}`} home={s.home} onRestart={() => restart(s.n)} onHome={() => restart(s.n, true)} />
          </div>
        ))}
        {!shells.length && <Empty icon="terminal" title="No shell open"><p>A shell starts in the project folder with forge, cast, anvil and chisel on its PATH.</p><Button kind="primary" icon="plus" onClick={add}>New shell</Button></Empty>}
      </div>
    </div>
  )
}
