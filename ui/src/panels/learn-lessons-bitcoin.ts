import type { Lesson, Widget } from './learn-types'

const w = (view: string): Widget => ({ kind: 'lab', lab: 'bitcoin', view })
const topic = 'Bitcoin'

/** Bitcoin on the private chain. */
export const BITCOIN: Lesson[] = [
  {
    id: 'btc-coins', topic, title: 'Coins, not accounts',
    summary: 'A balance is a sum of coins, and a payment uses whole coins up.',
    steps: [
      {
        title: 'A balance is a list',
        text: `A Bitcoin chain holds no accounts and no balances. It holds **coins**: outputs of earlier transactions that nobody has spent yet. They are often called UTXOs, unspent transaction outputs.

Each coin has an amount and a lock that says who may spend it. It is named by the transaction that made it and its position there.

A wallet's "balance" is a number it adds up for you: all the coins it has the keys for. Two payments to the same person do not merge. They stay two coins until that person spends them.

This experiment sends Alice two payments on your private chain, puts them in a block and then lists her coins.`,
        widget: w('coins'),
        check: { question: 'Alice receives 0.3 and then 0.2 BTC. By how many does the number of her coins grow?', key: 'added' },
      },
      {
        title: 'Whole coins, and change',
        text: `A coin cannot be partly spent. A transaction uses it up and makes new ones. To pay 0.2 BTC out of a coin of 0.5, Alice's wallet makes two outputs: one for Bob, and one back to an address of her own, called the **change**.

The fee is not written in the transaction. It is what goes in minus what comes out, and the miner of the block takes it.

The experiment gives Alice a fresh coin of exactly 0.5 BTC, then builds, signs and mines the payment. Work out the change before you press the button. One BTC is 100,000,000 satoshi.`,
        widget: w('payment'),
        check: { question: 'With the values shown (0.2 BTC, fee 1,000 satoshi), how large is the change, in satoshi?', key: 'change' },
      },
      {
        title: 'The forgotten change',
        text: `What if the output for the change is missing? The transaction is still valid. Everything that goes in and is not paid out again is the fee.

Wallets add the change for you. The risk is in building transactions by hand or with your own code.

Bitcoin Core's commands that send or test a transaction refuse a very high fee rate unless you switch that limit off. It is a protection in your own software, not a rule of the network: a miner would be glad to take the transaction.

The experiment builds it and asks the node about it twice. It does **not** send it.`,
        widget: w('forgot'),
        check: { question: 'Alice spends a coin of 0.5 BTC and only pays Bob 0.2. What fee does it pay, in satoshi?', key: 'fee' },
      },
    ],
  },
  {
    id: 'btc-fees', topic, title: 'Fees and waiting',
    summary: 'Room in a block is sold by the byte.',
    steps: [
      {
        title: 'A price per byte',
        text: `A transaction that was sent but is in no block yet waits in each node's **mempool**. Blocks have limited room, so a miner who wants the most money takes what pays best **for its size**, not the largest fee. Size is counted in virtual bytes (vbytes), and the price in satoshi per vbyte.

Each extra output makes a transaction longer. Below, B makes eleven payments at once, so it pays more in total than A or C.

Your private chain has plenty of room. So the experiment plays a miner with room for one of the three, and takes the one that stands first in the node's own block template.`,
        widget: w('market'),
        check: { question: 'Which payment gets into the block: A, B or C?', key: 'winner' },
      },
      {
        title: 'Paying more afterwards',
        text: `A payment that waits too long can be replaced: a new transaction that spends the **same coin** and pays a higher fee. Nodes drop the old one. This is called replace-by-fee.

Since version 28, Bitcoin Core accepts such a replacement by default, whether or not the first transaction said that it may be replaced. A replacement must pay for itself: more than the old fee, by an amount that grows with its size, so that nobody can make nodes pass on new versions for nothing.

The experiment sends a payment, offers a different version with the same fee, and then one that pays more.`,
        widget: w('replace'),
        check: { question: 'Will the node take another version that pays the same fee? (yes or no)', key: 'equal' },
      },
      {
        title: 'A child that pays for its parent',
        text: `The receiver of a stuck payment cannot replace it, because only the sender can sign for its coins. But the receiver can spend the new coin **while it is still waiting**, with a high fee. That second transaction is the child. It can only be in a block if the parent is, so a miner looks at the two together. This is called child-pays-for-parent.

Alice pays Bob at 1 satoshi per vbyte. Another payment, the rival, offers 5. Then Bob spends Alice's payment with a child that offers 30.

Predict which of parent and rival stands first in the block template once the child is there.`,
        widget: w('cpfp'),
        check: { question: 'With the child waiting, which stands first: parent or rival?', key: 'first' },
      },
    ],
  },
  {
    id: 'btc-double-spend', topic, title: 'Double spends and confirmations',
    summary: 'Why a payment is not final when you first see it.',
    steps: [
      {
        title: 'One coin, two transactions',
        text: `Alice can sign two different transactions that spend the same coin: one pays Bob, one pays herself. Both signatures are correct. Only one of the two can ever be in the chain, because a coin is spent once. Trying to use it twice is a **double spend**.

While neither is in a block, nothing is decided. Bob's wallet may show the money as incoming, but the second transaction can still take its place, above all if it pays a higher fee.

The experiment sends the first, then the second, and looks at which one the node still holds.`,
        widget: w('double'),
        check: { question: 'The second one pays a higher fee. Which is waiting afterwards: first or second?', key: 'waiting' },
      },
      {
        title: 'A block can be taken back',
        text: `A transaction in a block has one **confirmation**. Each block on top adds one. But two miners can find blocks at about the same time, and nodes then move to whichever branch gets the most work. A block that loses is dropped with everything in it.

Somebody with much mining power can do this on purpose: pay, wait for the goods, then publish a longer branch in which the coin goes back to them.

First put a payment to Bob in a block. Then make your node reject that block, and mine two others that contain the second spend instead.`,
        widget: w('reorg'),
        check: { question: 'After the two new blocks, is the payment to Bob still in the chain? (yes or no)', key: 'still' },
      },
      {
        title: 'How many blocks to wait',
        text: `Each block on top makes a reversal harder, because the attacker has to build a branch that overtakes all of them. Section 11 of the Bitcoin paper calculates the chance that an attacker with a share *q* of the mining power ever does so, when the payment has *z* blocks on top.

With less than half of the power, the chance falls quickly as *z* grows. With half or more it is certain.

There is no number of blocks that gives certainty. The receiver chooses a risk, and waits longer for larger amounts. The often quoted "six confirmations" is a habit, not a rule of the protocol.`,
        widget: w('odds'),
        check: { question: 'The attacker has 30%. How many blocks are needed to get the chance below 0.1%?', key: 'blocks' },
      },
    ],
  },
  {
    id: 'btc-difficulty', topic, title: 'Difficulty',
    summary: 'How the target follows the miners.',
    steps: [
      {
        title: 'Every 2,016 blocks',
        text: `A block counts only if its hash is no larger than the **target**. Every 2,016 blocks each node calculates a new target from the times in the block headers. The old one is multiplied by the time the period took, and divided by two weeks. A smaller target means more work, a higher **difficulty**.

One adjustment never moves it by more than a factor of 4. The arithmetic uses whole numbers, and the header stores the target in a short form of 4 bytes, the **bits**, which cuts off the lower digits. All nodes must get the same result, to the last bit.

The time runs from the first to the last block of the period, so it misses one of the 2,016 gaps. This small error is part of the rules now.`,
        widget: w('target'),
        check: { question: 'Block 32,256: the period took less than two weeks. Is the new target smaller or larger?', key: 'target' },
      },
      {
        title: 'Miners join and leave',
        text: `Nobody tells the network how much mining power there is. It only sees how fast blocks arrive.

If miners leave, blocks come more slowly until the next adjustment, and the period lasts longer than two weeks. If miners join, blocks come faster. After the adjustment the average is near ten minutes again, as long as the power then stays the same.

This experiment is a **model**: it applies the real rule to average block times. Real blocks arrive at random around the average.

Predict the time between blocks right after half of the miners leave.`,
        widget: w('miners'),
        check: { question: 'Half of the miners leave. How many minutes apart are blocks until the next adjustment?', key: 'minutes' },
      },
      {
        title: 'Your private chain',
        text: `Your private chain runs in Bitcoin Core's **regtest** mode. There the target is as easy as it can be and is never adjusted, so that you can make a block whenever you like.

So you cannot watch the adjustment happen on it. Compare the bits of the first block with those of the newest one.

On the main network the target is adjusted every 2,016 blocks by the rule of the first step. The public test networks adjust it too, with some exceptions of their own, so that they do not stall when miners leave.`,
        widget: w('regtest'),
        check: { question: 'Does the newest block have the same bits as block 1? (yes or no)', key: 'same' },
      },
    ],
  },
  {
    id: 'btc-channels', topic, title: 'Payment channels',
    summary: 'Many payments, two transactions on the chain.',
    steps: [
      {
        title: 'Lock coins together',
        text: `A **payment channel** lets two people pay each other many times with only two transactions on the chain. First they lock coins in one output that needs **both** signatures: 2-of-2.

Alone, neither can move it. So before the funding is sent, they sign a way out: a **commitment transaction** that spends the output and divides it as they agree. It is signed and kept, not sent. Each side holds its own version, with the other's signature already on it.

The scripts and transactions here are real and Bitcoin Core judges them. The two channel keys are made in this page, for your private chain only.`,
        widget: w('open'),
        check: { question: 'Can Alice take the locked coins back with her signature alone? (yes or no)', key: 'alone' },
      },
      {
        title: 'Pay without the chain',
        text: `To pay, both sign new commitment transactions with the new amounts. Nothing is sent. Then each **revokes** the old state by giving the other a secret: the revocation key of their old version.

The order matters: first sign the new state, then give up the old one. So each side always has a way out.

The old transactions still exist and their signatures stay valid. What changed is that using one is now dangerous, as the last step shows. That is the whole idea: payments are instant and cost no fee on the chain, because the chain does not see them.`,
        widget: w('update'),
        check: { question: 'How many of the commitment transactions are on the chain or waiting after two payments?', key: 'sent' },
      },
      {
        title: 'Close with the newest state',
        text: `To close alone, one side adds their signature to their newest commitment and sends it. It pays the other side at once. The sender's own part goes to a script with two ways out: the sender after a **delay**, or the other side at once with the revocation key.

The delay here is 6 blocks, to keep the experiment short. Real channels usually use far more.

Both can also close together: they sign one plain transaction that pays each side directly, with no delay. That is the normal and cheaper way. The experiment shows the other one, which needs no help from the partner.`,
        widget: w('close'),
        check: { question: 'Alice tries to take her part when the closing transaction has 1 block. accepted or refused?', key: 'early' },
      },
      {
        title: 'Send an old state',
        text: `Alice had 700,000 satoshi at the start and has 200,000 now. She sends her **old** commitment. The chain cannot know that it is old.

Bob knows: he has its revocation key. Within the delay he can take Alice's part with it. If he does not look in time, the cheat works. A side must therefore watch the chain, or have somebody watch for it.

A real Lightning channel does more. It builds the revocation key so that neither side knows it too early (here the script asks for two separate signatures). It passes payments through other people with hash locks (HTLCs), adds ways to raise the fee at closing, and keeps the history in compact form.`,
        widget: w('cheat'),
        check: { question: 'Alice sends state 0 and Bob is watching. Who gets Alice\'s part: alice or bob?', key: 'taker' },
      },
    ],
  },
]
