import { answerTrust, useStore, type Power } from '../store'
import { Icon } from './Icon'
import { Button, Modal } from './ui'

const POWERS: Record<string, (value: string) => string> = {
  compiler: (v) => `Compile with a program of its own choice: ${v}`,
  solver: (v) => `Run a program of its own choice as the solver of symbolic tests: ${v}`,
  comment: (v) => `Give its tests more than its settings do (files to write or read, or a program to run as solver), by a comment: ${v}`,
  ffi: () => 'Let its tests start any program on your computer (ffi)',
  write: (v) => `Let its tests write files in ${v}`,
  read: (v) => `Let its tests read files outside the project, in ${v}`,
  delete: (v) => `Have Forge delete everything in a folder that is not its own, when it is cleaned or rebuilt by force: ${v}`,
  git: (v) => `Make Git run a program, in a terminal of yours: ${v}`,
  env: (v) => `Set ${v} through its .env file, which Foundry loads and which can change how programs are started`,
  unreadable: () => 'Something that cannot be told: its settings could not be read, so this list may be incomplete',
}
const words = (p: Power) => (POWERS[p.kind] ?? ((v: string) => `${p.kind}: ${v}`))(p.value)

/** The question whether anything of the open project may run. */
export function TrustQuestion() {
  const q = useStore((s) => s.trustQuestion)
  if (!q) return null
  return (
    <Modal title="Do you trust this project?" onClose={() => void answerTrust(false)} footer={
      <><Button autoFocus onClick={() => void answerTrust(false)}>Do not run it</Button><Button kind="primary" onClick={() => void answerTrust(true)}>Trust and continue</Button></>
    }>
      <div className="stack">
        <code className="learn-wrap">{q.root}</code>
        <p>To build, test or scan a project is to run code from its folder, and so are commands typed in a terminal there. Its tests can read your environment variables and open network connections. Say yes only if you know where it comes from.</p>
        {q.powers.length > 0 && (
          <div className="trust-powers">
            <p><Icon name="warning" size={14} /> <b>Its settings ask for more than usual:</b></p>
            <ul>{q.powers.map((p) => <li key={`${p.kind}${p.value}`}>{words(p)}</li>)}</ul>
          </div>
        )}
        <p className="muted">Without trust you can still read, edit and format its files. You will be asked again if its settings ask for something new.</p>
      </div>
    </Modal>
  )
}
