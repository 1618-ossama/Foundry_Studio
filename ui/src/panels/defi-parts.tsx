import type { ReactNode } from 'react'
import { Button, ErrorBox } from '../components/ui'
import { errText } from '../lib/format'
import { useDefi } from './defi-lab'

/** What a model is, its parameters and the button that (re)deploys it; everything else once it exists. */
export function ModelShell({ intro, simplified, params, deployed, onDeploy, invalid, failed, error, children }: {
  intro: string; simplified: string; params?: ReactNode; deployed: boolean; onDeploy: () => unknown; invalid?: boolean; failed: string | null; error: string | null; children?: ReactNode
}) {
  const busy = useDefi((s) => s.busy)
  return (
    <div className="pad">
      <p>{intro}</p>
      <p className="muted">Simplified: {simplified}</p>
      <div className="row end defi-params">
        {params}
        <Button kind={deployed ? undefined : 'primary'} icon={deployed ? 'refresh' : 'play'} disabled={!!busy || invalid} onClick={onDeploy}>{deployed ? 'Redeploy model' : 'Deploy model'}</Button>
      </div>
      {(failed || error) && <ErrorBox error={(error ?? failed)!} />}
      {deployed ? children : <p className="muted">Nothing deployed yet. Deploying sends real transactions to your local node, on top of the lab’s tokens and accounts.</p>}
    </div>
  )
}

/** Runs an action and keeps its error next to the form. */
export const attempt = (setError: (e: string | null) => void) => async (f: () => Promise<unknown>) => {
  setError(null)
  try {
    await f()
  } catch (e) {
    setError(errText(e))
  }
}

export function Changes({ rows }: { rows: [string, ReactNode, ReactNode][] }) {
  return (
    <div className="defi-scroll">
      <table className="table defi-changes">
        <thead><tr><th>What</th><th className="num">Before</th><th className="num">After</th></tr></thead>
        <tbody>{rows.map(([k, a, b]) => <tr key={k}><td>{k}</td><td className="num">{a}</td><td className="num">{b}</td></tr>)}</tbody>
      </table>
    </div>
  )
}
