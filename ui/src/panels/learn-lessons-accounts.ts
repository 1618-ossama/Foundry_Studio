import type { Lesson, Widget } from './learn-types'

const w = (view: string): Widget => ({ kind: 'lab', lab: 'accounts', view, anvil: true })
const topic = 'Accounts and rollups'

/** Smart accounts and rollups. */
export const ACCOUNTS: Lesson[] = [
  {
    id: 'contract-accounts', topic, title: 'Accounts made of code',
    summary: 'What one private key cannot do, and an account that sets its own rules.',
    steps: [
      {
        title: 'What one key cannot do',
        text: `An ordinary Ethereum account is a private key and nothing more. The protocol fixes its rules, and nobody can change them:

- **One key** can do everything. There is no second key with less power, and no daily limit.
- **One call** for each transaction. Three payments are three signatures, and one may fail while the others stay.
- **It pays its own gas.** An account without ether cannot send anything, even if somebody else would gladly pay.

The **nonce** of an account counts the transactions it has sent. It makes sure that each one is included only once, and in order.

Pay three people from one of the node's accounts, and watch the nonce.`,
        widget: w('plain'),
        check: { question: 'By how much does the nonce of the sender rise when it pays three people?', key: 'rise' },
      },
      {
        title: 'An account that checks signatures',
        text: `A contract can hold ether too, and it can decide for itself whom to obey. The **SmartAccount** here takes a list of calls and a signature. It rebuilds the signed message from the calls, its own address, the chain and a counter, recovers the signer with \`ecrecover\`, and only then makes the calls.

The key that signs holds no ether. Another account sends the transaction and pays the gas: the contract does not care who delivers a signed list.

The calls happen together. If one fails, all are undone.

Afterwards, try to use the signature a second time, and to change the amounts after signing.`,
        widget: w('batch'),
        check: { question: 'How many transactions do the three payments take from the contract account?', key: 'transactions' },
      },
      {
        title: 'A second key with a limit',
        text: `Because the rules are code, they can say that different keys may do different things. This account has a **second key**, for a phone or a program that pays small bills. It may only send ether, at most 1 ETH each day. The owner's key has no limit.

A stolen second key then costs one day's limit for each day until somebody stops it. Here the key is fixed when the account is deployed. A real account lets the owner replace it, and usually also has a way to recover when the owner's key is lost.

Try what the limit forbids.`,
        widget: w('limit'),
        check: { question: 'The limit is 1 ETH. How many of three payments of 0.4 ETH by the second key go through?', key: 'through' },
      },
    ],
  },
  {
    id: 'sponsored-operations', topic, title: 'Somebody else pays',
    summary: 'Signed operations, a bundler, an entry point and a paymaster: the idea of ERC-4337.',
    steps: [
      {
        title: 'An operation, not a transaction',
        text: `Somebody still has to send a transaction for a contract account. **ERC-4337** organises this without changing the protocol:

- The owner signs an **operation**: the call to make, a nonce and the most it may cost.
- A **bundler** puts operations into a transaction and pays its gas.
- An **entry point** contract first *validates* each operation (nonce, signature, enough money), then *executes* it, and repays the bundler out of the deposit of whoever pays.

Our MiniEntryPoint is much smaller than the real one. The real one can also create the account with its first operation, prices several kinds of gas, validates all operations before it executes any, lets an account pay the entry point during validation, and holds paymasters to stricter rules.`,
        widget: w('op-self'),
        check: { question: 'How much wei does the key that signs the operation spend?', key: 'spent' },
      },
      {
        title: 'A paymaster pays',
        text: `An operation may name a **paymaster**, a contract that agrees to be charged instead of the account. The entry point asks it during validation, and takes the fee from the paymaster's deposit.

Why would anybody do that? An application may pay for its new users, who then need no ether to begin. Another paymaster may take a token from the user and pay the gas in ether itself. This one is the simplest: it pays for the accounts on a list that its owner keeps.

The account here is new, holds nothing and has no deposit.`,
        widget: w('op-paymaster'),
        check: { question: 'How much wei of its own does the account pay for the operation?', key: 'own' },
      },
      {
        title: 'When the call fails',
        text: `Validation and execution are separate on purpose. Validation asks one question: has this account agreed, and can the fee be paid? Execution then does what was asked, and that can fail like any call: a price has moved, a balance is too small.

This operation is signed correctly. It pokes the board and then pays 5 ETH from an account that holds 1 ETH.

Think about who carries the cost. The bundler has spent gas on it, and has no way to get it back except through the entry point.`,
        widget: w('op-failed'),
        check: { question: 'Is the bundler paid for an operation whose call fails? (yes or no)', key: 'paid' },
      },
      {
        title: 'When the check fails',
        text: `Now the signature is from a key that the account does not know. The entry point may not charge the account: otherwise anybody could empty it by inventing operations. So it reverts the whole transaction.

But a reverted transaction still uses gas, and somebody sent it.

Then replay a handled operation. The entry point keeps a **nonce** for every account and counts it up in validation, so a signed operation is good for one use. The signed message also names the chain and the entry point, so it cannot be carried to another.`,
        widget: w('op-refused'),
        check: { question: 'How much wei does the bundler receive for an operation that fails validation?', key: 'received' },
      },
    ],
  },
  {
    id: 'borrowed-code', topic, title: 'An account borrows code',
    summary: 'EIP-7702: an ordinary account that points to a contract, and what can go wrong.',
    steps: [
      {
        title: 'Sign an authorisation',
        text: `A contract account is a new address. **EIP-7702** lets an ordinary account keep its address and use the code of a contract.

The account signs a small **authorisation**: the chain, the address of the contract, and its own nonce. A chain number of zero would make it valid on every chain. A **set-code transaction**, of type 4, carries it to the chain, and anybody may send that transaction.

From then on the account's code is a pointer: the bytes \`0xef0100\` followed by the contract's address. A call to the account runs the contract's code with the account's balance and storage. The pointer stays until it is replaced, and the key works as before.`,
        widget: w('delegate'),
        check: { question: 'How many bytes of code does the account have afterwards?', key: 'bytes' },
      },
      {
        title: 'Several calls from your own address',
        text: `With the code of a **Batcher**, the account can send a transaction to itself that makes several calls, all or nothing. This is the familiar "approve and swap in one click", without a new address.

The Batcher obeys only when the caller is the account itself:

\`\`\`solidity
if (msg.sender != address(this)) revert OnlyMyself();
\`\`\`

Without that line, anybody could send the account a list of calls and have it carried out. The code is shared; the address, the money and the storage are your own.

One of the calls pokes a board that writes down who called it.`,
        widget: w('delegate-batch'),
        check: { question: 'Whom does the board see as the caller: the account or the delegate contract? (account or delegate)', key: 'caller' },
      },
      {
        title: 'Taking it back',
        text: `A delegation does not end with the transaction. To remove it, the account signs another authorisation, for the **zero address**, with its current nonce. Signing for another contract replaces the pointer in the same way. The key keeps this power whatever the borrowed code says.

Only the pointer goes. Whatever the borrowed code wrote into the account's **storage** stays there. A contract that is borrowed later finds those values in its own variables, so wallet contracts keep them in places that others are unlikely to use.`,
        widget: w('revoke'),
        check: { question: 'How many bytes of code does the account have after taking the delegation back?', key: 'bytes' },
      },
      {
        title: 'What a signature can give away',
        text: `An authorisation hands the account to a piece of code, for as long as the delegation lasts. It is far more than approving one payment, and a wallet should only offer contracts it knows.

A **sweeper** forwards whatever arrives. A thief who holds a leaked key, or an authorisation signed by mistake, can point the account at one. Ether sent to the account afterwards leaves it in the same transaction.

The other trap is subtle. Delegating runs no constructor. A wallet that is set up by an \`init\` function which anybody may call belongs to whoever calls it first. Such a function has to check that the account itself agreed.`,
        widget: w('danger'),
        check: { question: 'The account holds 5 ETH and delegates to the sweeper. Somebody sends it 1 ETH. How many ETH does it hold afterwards?', key: 'left' },
      },
    ],
  },
  {
    id: 'optimistic-rollup', topic, title: 'A small optimistic rollup',
    summary: 'Transactions run elsewhere, a root on the main chain, and a window to prove it wrong.',
    steps: [
      {
        title: 'A batch and a root',
        text: `A **rollup** runs transactions outside the main chain. A contract on the main chain holds the deposits and a **state root**: one hash for all balances on the rollup.

A **sequencer** orders the users' transactions, computes the new state and posts both the transactions and the new roots. The contract stores them without executing anything, which is why this is cheap. It is *optimistic*: a root counts unless somebody proves it wrong.

Because the transactions are on the main chain, anybody can compute the state again. Real rollups post them mostly in **blobs**.

Here there are four accounts. Carol also moves 1 ETH out.`,
        widget: w('roll-batch'),
        check: { question: 'Bob has 3 ETH, gets 2 and pays 1. What does Bob hold after the batch, in ETH?', key: 'bob' },
      },
      {
        title: 'Waiting to get out',
        text: `To leave the rollup, a user first moves ether out on the rollup, then shows the main chain contract that the state says so. The proof is the user's account and two hashes, a **Merkle proof** against a state root.

The contract accepts only a root that is **final**: its challenge window has passed without a proof of fraud. Carol's ether has been moved out in this batch. See whether she can have it at once.

Then let the window pass. Time on a local chain can be moved; on a real one there is only waiting, or selling the claim to somebody who is willing to wait.`,
        widget: w('roll-withdraw'),
        check: { question: 'Can Carol withdraw as soon as the batch is posted? (yes or no)', key: 'early' },
      },
      {
        title: 'Proving a root wrong',
        text: `This sequencer is a friend of Mallory. One posted root gives Mallory money that no transaction moved.

You find it by computing the state yourself and comparing. Then you **challenge** one transaction. You send the two accounts it touches, each with a Merkle proof against the root before it. The contract checks the proofs, the signature and the balance, computes what the root should be, and compares it with the sequencer's.

This works because the sequencer had to post a root after every transaction, and stands behind each with a **bond**. Try a correct transaction too.`,
        widget: w('roll-fraud'),
        check: { question: 'How many of the three transactions does the contract execute to decide?', key: 'executed' },
      },
      {
        title: 'When nobody looks',
        text: `A fraud proof protects only if somebody sends it in time. The contract cannot find a false root itself: it never ran the transactions. An optimistic rollup is as safe as its promise that at least one honest party holds the data, checks every batch and can get a challenge onto the main chain within the window.

A **validity rollup** works the other way round: with each root it posts a cryptographic proof that the root follows from the transactions. The contract checks the proof, so a false root is never accepted and there is no window to wait. Making such proofs takes far more computation, and this lesson does not imitate them.`,
        widget: w('roll-unwatched'),
        check: { question: 'Mallory deposited nothing. If nobody challenges in time, how many ETH can Mallory take?', key: 'taken' },
      },
    ],
  },
]
