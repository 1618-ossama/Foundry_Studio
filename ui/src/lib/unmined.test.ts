import { expect, test } from 'vitest'
import { changesUnmined } from './unmined'

test('what changes the chain without a block', () => {
  for (const m of ['anvil_setBalance', 'anvil_setStorageAt', 'anvil_setCode', 'hardhat_setNonce', 'anvil_addBalance', 'anvil_dealERC20', 'anvil_dropTransaction',
    'anvil_removePoolTransactions', 'anvil_reset', 'anvil_loadState', 'evm_revert', 'evm_setAccountNonce', 'evm_setTime', 'evm_setNextBlockTimestamp']) expect(changesUnmined(m), m).toBe(true)
})

test('reads, and what mines', () => {
  for (const m of ['eth_call', 'eth_getBalance', 'eth_getStorageAt', 'eth_sendTransaction', 'evm_mine', 'anvil_mine', 'anvil_reorg', 'evm_snapshot',
    'anvil_dumpState', 'anvil_getAutomine', 'anvil_impersonateAccount', 'debug_traceCall']) expect(changesUnmined(m), m).toBe(false)
})
