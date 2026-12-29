/**
 * Whether an RPC method changes what the node holds without mining a block, so that nothing else
 * tells the views to read again. Of what Anvil 1.10 and 1.11 offer, under its own and Hardhat's names:
 * anvil_set*, anvil_add* and anvil_deal* (balances, code, nonces, storage, tokens), anvil_drop* and
 * anvil_remove* (the pool), anvil_reset, anvil_loadState, evm_revert, evm_setAccount*, evm_setTime and
 * the like. The few among these that change nothing on screen only cost one more read.
 */
export const changesUnmined = (method: string) => /^((anvil|hardhat)_(set|add|deal|drop|remove|reset|revert|loadState)|evm_(set|revert))/.test(method)
