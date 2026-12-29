import { useState } from 'react'
import { call } from '../backend'
import { Button, Modal } from '../components/ui'

const focus = (e: HTMLElement | null) => e?.focus()

/** The licences of everything in the AppImage, generated when it is built. */
export default function Notices() {
  const [shown, setShown] = useState<{ text: string | null } | null>(null)
  return (
    <>
      <div className="row"><Button onClick={async () => setShown(await call<{ text: string | null }>('app.notices'))}>Third-party notices</Button></div>
      {shown && (
        <Modal title="Third-party notices" onClose={() => setShown(null)}>
          {/* Focused, so that Escape closes and the arrow keys scroll. */}
          <div tabIndex={-1} ref={focus}>
            {shown.text === null
              ? <p>This copy was not started from an AppImage, so it has no generated notices. Build one with <span className="mono">scripts/build-appimage.sh</span>, or see <span className="mono">docs/dependencies.md</span>.</p>
              : <pre className="set-notices">{shown.text}</pre>}
          </div>
        </Modal>
      )}
    </>
  )
}
