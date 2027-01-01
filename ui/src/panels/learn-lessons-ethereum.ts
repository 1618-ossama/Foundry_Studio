import type { Lesson, Widget } from './learn-types'

const w = (view: string, values?: Record<string, string>): Widget => ({ kind: 'lab', lab: 'ethereum', view, values, anvil: true })
const topic = 'Ethereum in depth'

/** Ethereum below the contracts: state, proofs, fees, blobs. */
export const ETHEREUM: Lesson[] = [
  {
    id: 'rlp', topic, title: 'What a transaction is made of',
    summary: 'RLP, the fields of a signed transaction, and where its hash comes from.',
    steps: [
      {
        title: 'RLP: bytes and lists',
        text: `Ethereum writes transactions, blocks and much of its state with **RLP** (recursive length prefix). It knows two things only: a string of bytes, and a list of items.

A single byte below \`0x80\` stands for itself. Any other string gets a header in front that gives its length. A list gets a header too, followed by its items, one after another. A number is written as its bytes without leading zeros, so zero is the empty string.

RLP does not say whether bytes are a number, a text or an address. The reader has to know which field comes where. Because there is only one correct way to write each value, the same data always gives the same hash.`,
        widget: { kind: 'lab', lab: 'ethereum', view: 'rlp' },
        check: { question: 'How many bytes long is the encoding of ["cat", "dog"]?', key: 'length' },
      },
      {
        title: 'A transaction, byte by byte',
        text: `A signed transaction is a list of fields. For the usual kind, **type 2** (EIP-1559), one byte with the type stands in front of the list.

The last three fields are the signature. The sender signs the Keccak-256 hash of everything before it, together with the type byte. The sender address is not stored: it is calculated from the signature.

The **transaction hash** is the Keccak-256 hash of all the bytes, signature included. Send a transfer, then compare the bytes built here with the ones the node holds.`,
        widget: w('tx'),
        check: { question: 'What is the first byte of the raw bytes of an EIP-1559 transfer? Write it as 0x…', key: 'first' },
      },
      {
        title: 'Older and newer types',
        text: `The first byte tells a reader how to decode the rest. A **legacy** transaction has no type byte: it starts directly with the header of its list, which is always \`0xc0\` or more. Types 1 to 4 use the byte values 1 to 4, so the two cannot be confused.

Legacy transactions keep the chain id inside the signature value \`v\` (EIP-155). Without it, a transaction signed for one chain could be sent again on another.

Send a legacy transfer and look at its first byte and its \`v\`. Then try a type 1 transaction with an access list.`,
        widget: w('tx', { type: '0' }),
        check: { question: 'What is the first byte of this legacy transfer? Write it as 0x…', key: 'first', hint: 'A list longer than 55 bytes starts with 0xf7 plus the number of bytes of its length.' },
      },
    ],
  },
  {
    id: 'state-trie', topic, title: 'The state and its proofs',
    summary: 'How every balance and storage slot leads to one hash in the block header.',
    steps: [
      {
        title: 'From an account to one hash',
        text: `All accounts live in one tree, a **Merkle Patricia trie**. The path to an account is the Keccak-256 hash of its address, read one hex digit (nibble) at a time.

A **branch** node has 16 ways on, one per nibble, and room for a value. An **extension** skips nibbles that all keys below share. A **leaf** holds the rest of the path and the value. Each node is referred to by its hash, so the hash of the top node, the **state root**, fixes everything. It is in every block header.

The node sends the nodes on the path (\`eth_getProof\`). This page checks them itself. It mines a block first, because Anvil's header does not include balances set by hand.`,
        widget: w('account'),
        check: { question: 'How many values does the trie hold for one account?', key: 'items', hint: 'What does an account need: how often it sent, what it owns, what it stores, what code it runs.' },
      },
      {
        title: 'Change one thing',
        text: `Suppose someone sends you a proof and wants you to believe that an account holds a million ether. They rewrite the last node, which holds the balance.

You do not need to trust them, or to keep the state yourself. You need only the state root from a block header that you already accept. The rewritten node has another hash than the one its parent names, and the check stops there.

Which node is it? Nodes are numbered from the top, starting at 1. A proof of this account has a few nodes, more on a chain with more accounts.`,
        widget: w('tamper'),
        check: { question: 'At which node does the check of the forged proof fail?', key: 'failed', hint: 'The forger changed the last node. How many nodes did the previous step show?' },
      },
      {
        title: 'A storage slot: two tries',
        text: `Each contract has a storage trie of its own. Its root is one of the four values of the account. The path to a slot is the Keccak-256 hash of the slot number.

So a proof of a slot has two parts. The first goes from the state root to the account and ends at the storage root. The second goes from the storage root to the slot.

The experiment creates a contract whose constructor writes \`100 × (n + 1)\` into slot \`n\`, for slots 0 to 15. Then it proves one slot against the block header.`,
        widget: w('storage'),
        check: { question: 'What value does the proof show for slot 3?', key: 'value' },
      },
      {
        title: 'Proof that something is not there',
        text: `A trie can also show that a key is absent. Walk along the key as before. If a branch has nothing under the next nibble, or the only leaf or extension that way has a different path, no entry with this key can exist: it would have had to be there.

This matters. A node cannot claim an empty balance for a full account, and it cannot hide an account: both would need other hashes.

An address that nobody ever used has no leaf at all. The node answers that its balance is 0, and the proof shows why that is true.`,
        widget: w('absent'),
        check: { question: 'Is an address that was never used present or absent in the state?', key: 'answer' },
      },
    ],
  },
  {
    id: 'fee-market', topic, title: 'The fee market',
    summary: 'The base fee, what is burned, and a transaction that has to wait.',
    steps: [
      {
        title: 'Full blocks raise the price',
        text: `Every block has a **base fee**, a price per unit of gas that each transaction in it must pay. No one chooses it: it follows from the block before.

The target is half of the gas limit. A block that uses exactly the target leaves the base fee as it is. A fuller block raises it, an emptier one lowers it, in proportion to the distance from the target and by at most one eighth.

The calculation uses whole numbers and rounds down, and a rise is at least 1 wei. Fill real blocks on Anvil and compare the formula with what the node does.`,
        widget: w('fill'),
        check: { question: 'After a completely full block, by what percent does the base fee change?', key: 'change' },
      },
      {
        title: 'Who gets the money',
        text: `A sender states two numbers. The **max fee per gas** is the most they will pay. The **priority fee** (tip) is what they offer the block producer on top of the base fee.

The price paid is the base fee plus the tip, but never more than the max fee. The part that is the base fee is **burned**: it is taken from the sender and given to nobody. Only the tip reaches the producer.

A plain transfer to an account that exists uses 21,000 gas. Send one with a tip of 2 gwei and follow the money. 1 gwei is 1,000,000,000 wei.`,
        widget: w('split'),
        check: { question: 'How many wei does the block producer receive for this transfer?', key: 'producer' },
      },
      {
        title: 'A transaction that waits',
        text: `A transaction cannot go into a block whose base fee is above its max fee. It may wait in the node until the base fee falls again.

Here a small transfer offers exactly the current base fee and almost no tip. Two larger transactions with a good tip fill the block, so the transfer is left out. The full block raises the base fee above what the transfer allows.

A wallet normally sets the max fee well above the current base fee for this reason. The sender still pays only the base fee plus the tip.`,
        widget: w('wait'),
        check: { question: 'After the full block, how many transactions are waiting?', key: 'waiting' },
      },
    ],
  },
  {
    id: 'blobs', topic, title: 'Blobs',
    summary: 'Cheap, temporary space for rollup data, with a price of its own.',
    steps: [
      {
        title: 'What a rollup puts into a blob',
        text: `A **rollup** runs transactions elsewhere and posts them to Ethereum, so that others can check its work. Since EIP-4844 it can post them in **blobs**: 131,072 bytes each, carried beside a type 3 transaction.

Contracts cannot read the bytes of a blob. The transaction holds only a hash that stands for them, and nodes keep the blobs for a limited time. In return they are priced apart from ordinary gas.

Send a small batch and look at what arrives. You pay for the whole blob, however little you put in.`,
        widget: w('blob'),
        check: { question: 'How much blob gas does a transaction with a few hundred bytes of data use?', key: 'blobgas', hint: 'One unit of blob gas for each byte of a blob.' },
      },
      {
        title: 'A second fee market',
        text: `Blob gas has its own base fee. It depends on the **excess blob gas**: a running total of what blocks used above a target. The limits are set by the hardfork; the node reports them below the result.

In the plain rule of EIP-4844, the next excess is the old excess, plus the blob gas used, minus the target, and never below zero. Since the Osaka hardfork (EIP-7918), when blob gas is very cheap compared with ordinary gas, part of the used amount is added instead. With the limits this Anvil uses by default (target 10, maximum 15), that part is one third, and so it is with those of Glamsterdam (14 and 21).

Put 15 blobs into one block. The excess starts at 0.`,
        widget: w('blobfee'),
        check: { question: 'How much excess blob gas does the next block record, after 15 blobs from an excess of 0?', key: 'excess', hint: 'Blob gas is very cheap here. Think of a third of 15 blobs.' },
      },
      {
        title: 'The price is exponential',
        text: `The blob base fee is \`1 wei × e^(excess / fraction)\`. Each extra amount of excess multiplies the price by the same factor, so demand that stays above the target makes blobs expensive quickly.

Nodes must agree to the last wei, so no floating point is used. EIP-4844 defines \`fake_exponential\`: it adds up the terms of the series of *e* with whole numbers until a term becomes zero.

On a test chain the price stays at its lowest value, because it takes many full blocks to move it. Calculate what it would be at a larger excess. e is about 2.718.`,
        widget: w('blobprice'),
        check: { question: 'What is the blob base fee in wei at an excess of 10,000,000?', key: 'price', hint: 'The update fraction is about 8.35 million by default, and 11.68 million under the rules of Glamsterdam. The result is rounded down.' },
      },
    ],
  },
  {
    id: 'logs-bloom', topic, title: 'Logs and bloom filters',
    summary: 'A 256-byte summary of the logs in a block, and why it can say "perhaps" wrongly.',
    steps: [
      {
        title: 'Three bits for each entry',
        text: `Contracts emit **logs**: an address, up to four topics and some data. Every receipt and every block header carry a **bloom filter** of 2,048 bits over the addresses and topics. The data is not in it.

For each entry, take its Keccak-256 hash. The first three pairs of bytes, each cut to 11 bits, give three positions. Those bits are set.

To ask whether a block may hold an entry, check its three bits. If one is zero, the entry is certainly not there.`,
        widget: w('bloom'),
        check: { question: 'How many bits are set for one log with one topic?', key: 'bits', hint: 'The address and the topic are one entry each.' },
      },
      {
        title: 'A false positive',
        text: `Bits set by different entries overlap. When a block has many logs, all three bits of an entry can be set although no log has it. The filter then says "perhaps", and the reader must look at the receipts.

The experiment emits 200 logs in one block. About a quarter of the bits become set, so roughly one topic in 60 passes by chance. It tries topics that no log has until one passes, then asks the node for logs with that topic.`,
        widget: w('bloomsearch'),
        check: { question: 'Does eth_getLogs return any log for the topic the filter let through? (yes or no)', key: 'matches' },
      },
    ],
  },
]
