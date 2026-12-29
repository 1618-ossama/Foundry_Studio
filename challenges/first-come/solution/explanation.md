A clone has no constructor of its own, so its setup is an ordinary function that anybody can call. The guard "only once" is there, but it does not say who gets that one time. Between `create` and `initialize` the vault belongs to whoever asks first, and because `create` is open too, that covers vaults that do not exist yet but have already been paid into.

The address was derived from the owner, which made it look as if the vault were already theirs. It only fixes where the vault will be, not who will control it.

**The fix** is to create and initialise in one transaction, and to let only the factory initialise. `vaultOf(owner)` then really means a vault owned by `owner`, whoever pays for deploying it. Another sound fix is for `initialize` to check that the vault's address is the one the factory gives for that owner.

What would not have been enough:

- Letting only the owner call `create` protects vaults not yet deployed, but not one already deployed and waiting.
- Requiring that the caller name themselves changes nothing: the attacker names themselves.
- Locking the shared `Vault` in its constructor is good practice, but each clone has its own storage and is as open as before.

Uninitialised proxies and implementations are a well-known source of real losses; the Parity multisig wallet incidents of 2017 both involved an initialisation function that someone else could call.
