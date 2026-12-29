`delegatecall` runs the safe's code on the proxy's storage. Storage has no names: the compiler numbers the slots in the order the variables are declared, in each contract separately. The proxy keeps `implementation` in slot 0 and `admin` in slot 1. To the safe, slot 0 is the base of `balanceOf` (a mapping keeps nothing there) and slot 1 is `lastDepositor`. So every deposit writes the credited address over the admin. Deposit, and you are the admin; upgrade to your own logic, and the ether is yours.

**The fix** used here keeps the proxy's two variables in slots that no ordinary layout reaches, derived from a hash as ERC-1967 lays down. The logic can then declare whatever it likes. Making `admin` an `immutable` would also protect the admin, as an immutable lives in the code and not in storage, but it would leave `implementation` in slot 0, waiting for the next version of the logic to write over it.

Another way is to reserve the first two slots in the safe with unused variables. It works for a fresh deployment, and every future version has to remember to do the same. For a proxy that already holds state, moving variables around is itself a risk: old values are then read by new names.

**What does not help:** asking more of the admin in `upgradeTo` (the admin really is you), or reordering the safe's variables so that something else lands on the proxy's slots.

In practice, use a maintained proxy such as OpenZeppelin's, and compare storage layouts (`forge inspect <contract> storage-layout`) before every upgrade. In 2022 the Audius protocol was taken over through a collision of this kind between a proxy and its logic.
