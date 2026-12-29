import type { ReactNode } from 'react'
import { Note } from '../components/ui'
import { ACCOUNTS_VIEWS } from './learn-accounts'
import { BITCOIN_VIEWS } from './learn-bitcoin'
import { ETHEREUM_VIEWS } from './learn-ethereum'
import type { LabName, Results, WidgetProps } from './learn-types'

/** One interactive part of a lesson. `onResult` is for what the learner's own run has shown. */
export type LabView = (p: { values: Record<string, string>; onResult: (r: Results) => void }) => ReactNode
const LABS: Record<LabName, Record<string, LabView>> = { bitcoin: BITCOIN_VIEWS, ethereum: ETHEREUM_VIEWS, accounts: ACCOUNTS_VIEWS }

export function Lab({ widget, onResult }: WidgetProps<'lab'>) {
  const View = LABS[widget.lab][widget.view]
  return View ? <View values={widget.values ?? {}} onResult={onResult} /> : <Note tone="warning">There is no experiment called {widget.view} in {widget.lab}.</Note>
}
