import type { FoundationView, Lesson, Widget } from './learn-types'

const w = (view: FoundationView, values?: Record<string, string>): Widget => ({ kind: 'foundation', view, values })
const topic = 'Foundations'

/** What Bitcoin and Ethereum share. None of it needs a node. */
export const FOUNDATIONS: Lesson[] = [
  {
    id: 'hashes', topic, title: 'Hashes',
    summary: 'Fingerprints of data, and why finding a special one takes work.',
    steps: [
      {
        title: 'One letter changes everything',
        text: `A hash function turns data of any length into a short, fixed-length value. The same data always gives the same value, and nobody knows a way to go back, or to find two inputs with the same one.

Change one letter and about **half of the bits** change, without any pattern. So a hash says nothing about how close two inputs are, only whether they are the same.

Bitcoin mostly uses SHA-256, twice in a row. Ethereum uses Keccak-256, an earlier form of what became SHA-3; the two give different results, so a library's \`sha3\` may not be the one you want.`,
        widget: w('hash'),
        check: { question: 'How many bytes long is a SHA-256 hash?', key: 'bytes' },
      },
      {
        title: 'Work that is easy to check',
        text: `Nobody can choose a hash. To get one that starts with a certain number of zero bits, the only way is to change something and try again. The number that is changed is called a **nonce**.

Each further zero bit doubles the tries needed on average. Checking the result takes one hash. That difference is **proof of work**, which secures Bitcoin. Ethereum used it, too, until it changed to proof of stake in 2022.

Run it a few times with other texts: a single search may be lucky or unlucky.`,
        widget: w('search'),
        check: { question: 'How many tries do 16 zero bits take on average?', key: 'expected' },
      },
    ],
  },
  {
    id: 'signatures', topic, title: 'Keys and signatures',
    summary: 'From one number to an address, and how to prove that you know the number.',
    steps: [
      {
        title: 'One key, many addresses',
        text: `A private key is a number. Multiplying a fixed point of the curve **secp256k1** by it gives another point: the public key. Going back is not feasible, as far as anyone knows. Bitcoin and Ethereum use the same curve.

An address is a short form of the public key:

- **Ethereum**: the last 20 bytes of the Keccak-256 hash of the point.
- **Bitcoin, original and SegWit**: the same 20-byte HASH160 of the compressed key, written in two ways.
- **Bitcoin, Taproot**: a point itself, changed slightly so that it can commit to scripts.

The key 1 gives the base point. Its addresses are known to everybody and emptied at once, as are those of 2, 3 and any key somebody might guess.`,
        widget: w('keys'),
      },
      {
        title: 'Signing and recovering',
        text: `A signature shows that somebody who knows the private key agreed to **exactly this message**. Anyone can check it with the public key. For another message it is not valid.

Ethereum transactions do not contain the sender. The address is calculated from the signature, which is also what \`ecrecover\` does in a contract. For a changed message that calculation usually **does not fail**: it returns an address that nobody has the key of. A contract therefore has to compare the result with the address it expects.`,
        widget: w('signature'),
        check: { question: 'For the changed message, does recovery give the same address, another one, or none?', key: 'recovered', hint: 'Answer same, other or none, then run the experiment.' },
      },
      {
        title: 'The number that must not repeat',
        text: `ECDSA needs a fresh secret number *k* for every signature. The first half of the signature, *r*, depends only on *k*. Two signatures with the same *r* are two equations with two unknowns, *k* and the private key, and can be solved with school algebra.

This has happened: signatures with a repeated or predictable *k* have cost people their coins. Wallets now calculate *k* from the key and the message (RFC 6979), so that it neither repeats nor depends on a random generator.

Change the second number and try again.`,
        widget: w('nonce'),
        check: { question: 'Which private key does the attack find?', key: 'found' },
      },
    ],
  },
  {
    id: 'seed-phrases', topic, title: 'Seed phrases',
    summary: 'How a few words become every address of a wallet.',
    steps: [
      {
        title: 'Words are numbers',
        text: `A seed phrase is random data, written so that people can copy it (BIP-39). The list has 2,048 words, so each word stands for 11 bits. Twelve words are 128 random bits and a 4-bit **checksum**, taken from their hash.

The checksum catches most mistakes in copying. It also means that you cannot choose twelve words yourself: most choices are not valid, and the valid ones would be far easier to guess than random ones.`,
        widget: w('seed'),
        check: { question: 'After eleven given words, how many of the 2,048 can stand last?', key: 'last', hint: 'The last word has 11 bits, and 4 of them are the checksum.' },
      },
      {
        title: 'One seed, a tree of keys',
        text: `The phrase and an optional passphrase are hashed 2,048 times into a seed. From it, keys are derived in a tree (BIP-32), and a **path** says which: purpose, coin, account, then the address. So one phrase holds the keys of several chains, and a wallet that shows other addresses than you expect is often only using another path.

A wrong passphrase is not refused. It leads to another, empty wallet.`,
        widget: w('derive'),
      },
      {
        title: 'Why some steps are hardened',
        text: `A shop can give its server an **extended public key**. The server can then derive every address, but spend from none.

It has a price. With that public information and the private key of *any single* address below it, the private key above can be calculated by a subtraction, and with it all the others.

A step marked with \`'\` in a path is **hardened**: it uses the private key of the parent, so neither this calculation nor deriving addresses from public data works across it. That is why the first three steps of a wallet path have that mark.`,
        widget: w('leak'),
        check: { question: 'Is the calculated key the real parent key? (yes or no)', key: 'parent' },
      },
    ],
  },
  {
    id: 'merkle', topic, title: 'Merkle trees',
    summary: 'One hash for a whole list, and short proofs that something is in it.',
    steps: [
      {
        title: 'A root and a proof',
        text: `Hash every entry, then hash the hashes in pairs until one is left: the **root**. It changes if any entry does.

To show that an entry is in the list, you only need the hash beside it at every level. The number of hashes grows with the logarithm of the list: 20 are enough for a million entries.

A Bitcoin block commits to its transactions this way. Contracts use it to store one root and not a list, for example of who may claim tokens; the pairs are then usually sorted, so that a proof need not say left or right. Ethereum's own state is kept in a different, related structure.

Click another leaf, and change the claimed one.`,
        widget: w('merkle', { leaves: 'Alice 10\nBob 20\nCarol 30\nDave 40\nErin 50\nFrank 60\nGrace 70\nHeidi 80' }),
        check: { question: 'How many hashes does a proof need with 8 leaves?', key: 'proof' },
      },
      {
        title: 'When two lists have one root',
        text: `The rules of a tree are part of its security. If a level has an odd number of hashes, Bitcoin pairs the last one with itself. So a list whose last entry is repeated can have the **same root** as the list without the repetition.

This was found as a flaw in Bitcoin Core in 2012 (CVE-2012-2459): a node could be given a valid block in an invalid, repeated form, note its hash as bad, and then refuse the real one. Nodes now refuse such repeated entries.

A related trap in contracts: if leaves are hashed the same way as pairs, an inner hash can be passed off as a leaf. The second tree here hashes leaves twice to prevent that.`,
        widget: w('twins'),
        check: { question: 'In the Bitcoin tree, are the two roots the same? (yes or no)', key: 'same' },
      },
    ],
  },
  {
    id: 'blocks', topic, title: 'Blocks and chains',
    summary: 'A real block header, and what happens to a chain when the past is changed.',
    steps: [
      {
        title: 'The first Bitcoin block',
        text: `A Bitcoin block header has 80 bytes: a version, the hash of the block before, the Merkle root of the transactions, a time, the target, and a nonce. The hash of these 80 bytes is the name of the block.

It has to be no larger than the **target**. This header is from January 2009 and is checked here, on your computer, with nothing but its own bytes. The block before is all zeros, because there was none.

Change any digit and read it again: the work is gone.`,
        widget: w('header'),
        check: { question: 'With how many zero bits does its hash start?', key: 'zeros', hint: 'The target asked for 32. Each hexadecimal zero is four bits.' },
      },
      {
        title: 'Changing the past',
        text: `Every block contains the hash of the one before. Change an old block and its hash changes, so the next block points to something that no longer exists, and so on to the end.

Mine the chain. Then change the content of **block 1** and mine again what is broken.

In a real network the others keep adding blocks meanwhile, and nodes follow the chain with the most work. Whoever wants to change the past has to do the work again *and* catch up, which is why a payment gets safer with every block on top. On Ethereum it is not work but the stake of validators that makes this expensive.`,
        widget: w('chain'),
        check: { question: 'After changing block 1 of 0 to 3, how many blocks have to be mined again?', key: 'again', hint: 'Mine the chain, change block 1, and mine again to see.' },
      },
    ],
  },
]
