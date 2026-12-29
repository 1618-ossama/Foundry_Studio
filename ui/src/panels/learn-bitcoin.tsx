// Bitcoin on the private chain. Widgets for the lessons in learn-lessons-bitcoin.ts.
import { CALC_VIEWS } from './learn-bitcoin-calc'
import { CHANNEL_VIEWS } from './learn-bitcoin-channel'
import { COIN_VIEWS } from './learn-bitcoin-coins'
import type { LabView } from './learn-labs'

export const BITCOIN_VIEWS: Record<string, LabView> = { ...COIN_VIEWS, ...CALC_VIEWS, ...CHANNEL_VIEWS }
