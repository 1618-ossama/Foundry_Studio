// Ethereum below the contracts: state, proofs, fees, blobs. Widgets for the lessons in learn-lessons-ethereum.ts.
import type { LabView } from './learn-labs'
import { BLOB_VIEWS } from './learn-ethereum-blobs'
import { BLOOM_VIEWS } from './learn-ethereum-bloom'
import { FEE_VIEWS } from './learn-ethereum-fees'
import { TRIE_VIEWS } from './learn-ethereum-trie'
import { TX_VIEWS } from './learn-ethereum-tx'
import './learn-ethereum.css'

export const ETHEREUM_VIEWS: Record<string, LabView> = { ...TX_VIEWS, ...TRIE_VIEWS, ...FEE_VIEWS, ...BLOB_VIEWS, ...BLOOM_VIEWS }
