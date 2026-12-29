import { useCallback, useEffect, useRef, useState } from 'react'
import { call } from '../backend'
import { Button, Empty, ErrorBox, Spacer, Toolbar } from '../components/ui'
import { errText } from '../lib/format'
import { openPanel } from '../store'
import { TermView, type TermHandle } from './term-view'
import './Chisel.css'

const SNIPPETS: { group: string; lines: [label: string, code: string][] }[] = [
  { group: 'Values', lines: [['Variable and sum', 'uint256 x = 41\nx + 1'], ['Largest uint256', 'type(uint256).max'], ['Unit literals', '1 ether / 1 gwei']] },
  { group: 'Hashing and ABI', lines: [['Hash a string', 'keccak256("hello")'], ['Function selector', 'bytes4(keccak256("transfer(address,uint256)"))'], ['abi.encode', 'abi.encode(uint256(1), address(this))'], ['abi.encodePacked', 'abi.encodePacked("a", uint8(2))']] },
  { group: 'EVM', lines: [['Block and sender', 'abi.encode(block.number, block.timestamp, msg.sender)'], ['Unchecked wrap', 'uint8 y\nunchecked { y--; }\ny'], ['Inline assembly', 'uint256 z\nassembly { z := add(2, 3) }\nz']] },
  { group: 'Session commands', lines: [['Help', '!help'], ['Generated source', '!source'], ['Show traces', '!traces'], ['Memory dump', '!memdump'], ['Clear session', '!clear']] },
]

export default function ChiselPanel() {
  const [tool, setTool] = useState<'checking' | 'ready' | 'missing' | { error: string }>('checking')
  const [run, setRun] = useState(0)
  const term = useRef<TermHandle>(null)

  const check = useCallback(async () => {
    try {
      const s = await call<{ tools: { name: string; path: string | null }[] }>('toolchain.status')
      setTool(s.tools.find((t) => t.name === 'chisel')?.path ? 'ready' : 'missing')
    } catch (e) {
      setTool({ error: errText(e) })
    }
  }, [])
  useEffect(() => void check(), [check])

  if (tool === 'checking') return <Empty title="Looking for chisel…" />
  if (typeof tool === 'object') return <div className="pad"><ErrorBox error={tool.error} /><div className="row"><Button icon="refresh" onClick={check}>Check again</Button></div></div>
  if (tool === 'missing') {
    return (
      <Empty icon="terminal" title="Chisel is not installed">
        <p>Chisel ships with Foundry. Install Foundry or point the app at your install, then check again.</p>
        <div className="row"><Button kind="primary" icon="gear" onClick={() => openPanel('settings')}>Open Settings</Button><Button icon="refresh" onClick={check}>Check again</Button></div>
      </Empty>
    )
  }
  return (
    <div className="fill">
      <Toolbar>
        <span className="muted chisel-intro">Solidity REPL: type an expression or statement and press Enter. Variables persist for the session.</span>
        <Spacer />
        <Button small icon="refresh" onClick={() => setRun(run + 1)}>Restart session</Button>
      </Toolbar>
      <div className="chisel-body">
        <div className="chisel-layout">
          <TermView key={run} kind="chisel" label="Chisel REPL" handle={term} onRestart={() => setRun(run + 1)} />
          <nav className="chisel-snippets" aria-label="Example snippets">
            {SNIPPETS.map((g) => (
              <section key={g.group}>
                <h3>{g.group}</h3>
                {g.lines.map(([label, code]) => (
                  <button key={label} type="button" title={`Run:\n${code}`} onClick={() => term.current?.run(code)}>
                    <span>{label}</span><code>{code.replaceAll('\n', ' ⏎ ')}</code>
                  </button>
                ))}
              </section>
            ))}
          </nav>
        </div>
      </div>
    </div>
  )
}
