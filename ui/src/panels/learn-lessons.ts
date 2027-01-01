import { ACCOUNTS } from './learn-lessons-accounts'
import { BITCOIN } from './learn-lessons-bitcoin'
import { ETHEREUM } from './learn-lessons-ethereum'
import { FOUNDATIONS } from './learn-lessons-foundations'
import type { Lesson, Widget } from './learn-types'

const program = (asm: string, calldata?: string, value?: string): Widget => ({ kind: 'program', asm: asm.trim(), calldata, value })
const bankSetup = (bank: string) => [
  { deploy: bank, as: 'bank' },
  { deploy: 'ReentrancyAttacker', as: 'attacker', args: ['$bank'] },
  { on: 'bank', fn: 'deposit', value: '5 ether', from: 1 },
]
const bankWidget = (bank: string): Widget => ({
  kind: 'contract',
  setup: bankSetup(bank),
  calls: [{ title: 'Attack with 1 ether', on: 'attacker', fn: 'attack', value: '1 ether', from: 2 }],
  watch: [
    { label: 'Bank balance', on: 'bank', balance: true },
    { label: 'Attacker balance', on: 'attacker', balance: true },
    { label: 'Re-entries', on: 'attacker', view: 'reentries' },
    { label: 'Victim deposit on the books', on: 'bank', view: 'balanceOf', args: ['$account1'], unit: 'wad' },
  ],
})

export const LESSONS: Lesson[] = [
  ...FOUNDATIONS,
  ...BITCOIN,
  {
    id: 'stack-machine', topic: 'EVM fundamentals', title: 'The stack machine',
    summary: 'Run bytecode one instruction at a time and watch the stack.',
    steps: [
      {
        title: 'Push, operate, return',
        text: `The EVM has no registers. Instructions take their operands from a **stack** of 256-bit words and push results back.

\`PUSH1 2\` and \`PUSH1 3\` leave two words on the stack, \`ADD\` replaces them with their sum. A caller cannot see the stack, so the result is stored in memory and returned.

Step through the program. Each step shows the stack *before* the instruction runs.`,
        widget: program(`
PUSH 2
PUSH 3
ADD
PUSH 0
MSTORE      ; memory[0..32] = sum
PUSH 32     ; size
PUSH 0      ; offset
RETURN`),
        check: { question: 'What number is returned?', key: 'return' },
      },
      {
        title: 'Operand order',
        text: `For non-commutative instructions the **top** of the stack is the first operand. \`SUB\` computes \`top - second\`, so the value you push last is the one subtracted *from*.

Arithmetic wraps modulo 2^256. Solidity 0.8 adds overflow checks as extra instructions; the raw opcodes never revert.`,
        widget: program(`
PUSH 3
PUSH 10
SUB         ; 10 - 3
PUSH 0
MSTORE
PUSH 32
PUSH 0
RETURN`),
        check: { question: 'What number is returned?', key: 'return' },
      },
      {
        title: 'Loops are jumps',
        text: `Control flow is \`JUMP\` and \`JUMPI\` to a \`JUMPDEST\` (written \`name:\` here). This program sums 1..n, where n is the first calldata word.

Change the calldata and watch the execution gas grow with every iteration: that is why unbounded loops can make a function impossible to call.`,
        widget: program(`
PUSH 0                  ; sum
PUSH 0  CALLDATALOAD    ; n sum
loop:
  DUP1 ISZERO @done JUMPI
  DUP1 SWAP2 ADD        ; sum+n n
  SWAP1
  PUSH 1 SWAP1 SUB      ; n-1 sum
  @loop JUMP
done:
POP
PUSH 0 MSTORE
PUSH 32 PUSH 0 RETURN`, '0x0000000000000000000000000000000000000000000000000000000000000005'),
        check: { question: 'What is the sum for the calldata shown?', key: 'return' },
      },
    ],
  },
  {
    id: 'memory-storage', topic: 'EVM fundamentals', title: 'Memory and storage',
    summary: 'Scratch space that vanishes with the call versus state that persists.',
    steps: [
      {
        title: 'Memory is per call',
        text: `**Memory** is a byte array that starts empty in every call and is discarded when the call ends. \`MSTORE\` writes 32 bytes at any offset; \`MLOAD\` reads them.

Memory is paid for by the highest offset touched, in 32-byte words: \`3·words + words²/512\`. The first \`MSTORE\` at offset 0 costs 6 (3 for the opcode, 3 for one word). Writing at offset \`0x1000\` grows memory to 129 words and costs 419.`,
        widget: program(`
PUSH 0xaa
PUSH 0
MSTORE          ; 1 word
PUSH 0xbb
PUSH 0x1000
MSTORE          ; 129 words
PUSH 0 MLOAD
PUSH 0 MSTORE
PUSH 32 PUSH 0 RETURN`),
      },
      {
        title: 'Storage persists',
        text: `**Storage** is a per-account map from 256-bit keys to 256-bit values that survives between transactions. It is by far the most expensive place to put data: the first write of a zero slot costs 22,100 gas, and 110,020 since Glamsterdam.

This experiment simulates the call (\`debug_traceCall\`), so the write is traced but not committed. Run it twice: the slot starts at zero both times.`,
        widget: program(`
PUSH 0  SLOAD       ; old value
PUSH 1  ADD
DUP1
PUSH 0  SSTORE      ; slot0 = old + 1
PUSH 0  MSTORE
PUSH 32 PUSH 0 RETURN`),
        check: { question: 'What will slot 0 contain at the end of the call?', key: 'slot:0' },
      },
    ],
  },
  {
    id: 'storage-layout', topic: 'Solidity execution and storage', title: 'Storage layout',
    summary: 'Packing, mappings, dynamic arrays and short strings, read slot by slot.',
    steps: [
      {
        title: 'Packing',
        text: `Solidity assigns state variables to slots in declaration order. Neighbours that fit in 32 bytes share a slot, filled from the **low-order** end.

In \`Layout\`, \`a\` (16 bytes), \`b\` (8 bytes) and \`flag\` (1 byte) all live in slot 0. Deploy, call \`setPacked\`, and read the raw word.`,
        widget: {
          kind: 'contract',
          setup: [{ deploy: 'Layout', as: 'layout' }],
          calls: [{ title: 'setPacked', on: 'layout', fn: 'setPacked', args: ['7', '9', 'false'] }],
          watch: [
            { label: 'slot 0 (a, b, flag)', on: 'layout', slot: '0' },
            { label: 'slot 1 (big)', on: 'layout', slot: '1' },
            { label: 'slot 2 (owner)', on: 'layout', slot: '2' },
          ],
        },
        check: { question: 'What will slot 0 contain after setPacked(7, 9, false)?', key: 'slot 0 (a, b, flag)', hint: 'Hex. b sits above the 16 bytes of a.' },
      },
      {
        title: 'Mappings and arrays',
        text: `A mapping's own slot (here slot 3) stays empty. The value for \`key\` is at \`keccak256(abi.encode(key, slot))\`.

A dynamic array keeps its **length** in its slot (slot 4) and its items consecutively from \`keccak256(slot)\`.`,
        widget: {
          kind: 'contract',
          setup: [{ deploy: 'Layout', as: 'layout' }],
          calls: [
            { title: 'setBalance', on: 'layout', fn: 'setBalance', args: ['$account1', '100'] },
            { title: 'push', on: 'layout', fn: 'push', args: ['42'] },
          ],
          watch: [
            { label: 'slot 3 (mapping)', on: 'layout', slot: '3' },
            { label: 'balances[account 1]', on: 'layout', mapping: { slot: '3', key: '$account1' } },
            { label: 'slot 4 (list length)', on: 'layout', slot: '4' },
            { label: 'list[0]', on: 'layout', array: { slot: '4', index: '0' } },
          ],
        },
        check: { question: 'After one push, what does slot 4 hold?', key: 'slot 4 (list length)' },
      },
      {
        title: 'Strings and computing slots',
        text: `A \`string\` or \`bytes\` of up to 31 bytes is stored inline: the data in the high bytes and \`length * 2\` in the lowest byte. Longer values store \`length * 2 + 1\` in the slot and the data at \`keccak256(slot)\`.

Set a short note, then one longer than 31 bytes.`,
        widget: {
          kind: 'contract',
          setup: [{ deploy: 'Layout', as: 'layout' }],
          calls: [
            { title: 'Short note', on: 'layout', fn: 'setNote', args: ['hi'] },
            { title: 'Long note', on: 'layout', fn: 'setNote', args: ['this note is deliberately longer than thirty-one bytes'] },
          ],
          watch: [
            { label: 'slot 5 (note)', on: 'layout', slot: '5' },
            { label: 'keccak256(5)', on: 'layout', array: { slot: '5', index: '0' } },
          ],
        },
        check: { question: 'Set the long note (54 bytes). What does slot 5 hold now?', key: 'slot 5 (note)', hint: 'Only length * 2 + 1. Hex or decimal.' },
      },
      {
        title: 'The same formula in cast',
        text: `\`cast index\` computes a mapping slot from the key type, key and declaration slot. It is the same hash the contract computes at runtime.`,
        widget: { kind: 'cast', commands: [
          { title: 'Slot of balances[account 1]', args: ['index', 'address', '$account1', '3'] },
          { title: 'Start of list data', args: ['keccak', '0x0000000000000000000000000000000000000000000000000000000000000004'] },
        ] },
      },
    ],
  },
  {
    id: 'execution', topic: 'Solidity execution and storage', title: 'How a call executes',
    summary: 'Selector dispatch, reverts and checked arithmetic.',
    steps: [
      {
        title: 'The function dispatcher',
        text: `A contract is one program with one entry point. Solidity's generated code loads the first four bytes of calldata, the **selector**, compares it with each function's \`bytes4(keccak256(signature))\`, and jumps to the match.

Below is a hand-written dispatcher for \`ping()\` (selector \`0x5c36b186\`). Change the calldata to see the revert path.`,
        widget: program(`
PUSH 0 CALLDATALOAD
PUSH 224 SHR            ; first 4 bytes
PUSH4 0x5c36b186 EQ     ; ping()
@ping JUMPI
PUSH 0 PUSH 0 REVERT    ; unknown selector
ping:
PUSH 1 PUSH 0 MSTORE
PUSH 32 PUSH 0 RETURN`, '0x5c36b186'),
        check: { question: 'What does ping() return?', key: 'return' },
      },
      {
        title: 'Reverts and panics',
        text: `A revert undoes every state change of the call and returns data describing why. \`require\` returns \`Error(string)\`; failed compiler checks such as overflow return \`Panic(uint256)\`.

The second transfer moves more than the sender has. \`balanceOf[from] -= value\` underflows, so Solidity 0.8 panics with code \`0x11\`. The failed transaction is still mined and still costs gas.`,
        widget: {
          kind: 'contract',
          setup: [
            { deploy: 'Token', as: 'token', args: ['Demo', 'DMO'] },
            { on: 'token', fn: 'mint', args: ['$account0', '100'] },
          ],
          calls: [
            { title: 'Transfer 40', on: 'token', fn: 'transfer', args: ['$account1', '40'] },
            { title: 'Transfer 500', on: 'token', fn: 'transfer', args: ['$account1', '500'] },
          ],
          watch: [
            { label: 'balance of account 0', on: 'token', view: 'balanceOf', args: ['$account0'] },
            { label: 'balance of account 1', on: 'token', view: 'balanceOf', args: ['$account1'] },
          ],
        },
        check: { question: 'Run "Transfer 500". Is the status success or revert?', key: 'status' },
      },
    ],
  },
  {
    id: 'abi', topic: 'ABI encoding', title: 'Encoding and decoding calldata',
    summary: 'Selectors, 32-byte words, offsets and dynamic tails.',
    steps: [
      {
        title: 'Static arguments',
        text: `Calldata is a 4-byte selector followed by the arguments in **32-byte words**. Numbers and addresses are padded on the left, \`bytesN\` on the right.

Edit the arguments and watch the words change.`,
        widget: { kind: 'abi', signature: 'transfer(address to, uint256 amount)', args: ['0x70997970C51812dc3A010C7d01b50e0d17dc79C8', '1000'] },
        check: { question: 'What is the selector of this signature?', key: 'selector', hint: 'The first four bytes of its keccak-256 hash.' },
      },
      {
        title: 'Dynamic types',
        text: `A \`string\`, \`bytes\` or array has no fixed size, so the **head** holds an *offset* to it and the data goes in the **tail**: first its length, then its contents. Offsets count from the start of the arguments, after the selector.`,
        widget: { kind: 'abi', signature: 'post(uint256 id, string title, uint256[] scores)', args: ['7', 'hello', '[10, 20]'] },
        check: { question: 'How many bytes into the arguments does the string start?', key: 'offset:title', hint: 'Three head words of 32 bytes.' },
      },
      {
        title: 'Encode and decode with cast',
        text: `\`cast\` performs the same encoding from the command line. \`abi-encode\` omits the selector; \`calldata\` includes it.`,
        widget: { kind: 'cast', commands: [
          { title: 'Selector', args: ['sig', 'transfer(address,uint256)'] },
          { title: 'Encode call', args: ['calldata', 'transfer(address,uint256)', '0x70997970C51812dc3A010C7d01b50e0d17dc79C8', '1000'] },
          { title: 'Decode call', args: ['decode-calldata', 'transfer(address,uint256)', '0xa9059cbb00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c800000000000000000000000000000000000000000000000000000000000003e8'] },
        ] },
      },
    ],
  },
  {
    id: 'gas', topic: 'Opcodes and gas', title: 'What instructions cost',
    summary: 'Cold and warm access, the SSTORE price list and refunds.',
    steps: [
      {
        title: 'Cold and warm',
        text: `Every transaction pays a base cost before running any code: 21,000 gas, or 15,000 since Glamsterdam if it sends no value. Instructions then have their own price.

The first access to a storage slot in a transaction is **cold** (\`SLOAD\` 2,100); later ones are **warm** (100). The same applies to other accounts: \`BALANCE\` costs 2,600 cold, or 3,000 since Glamsterdam, and 100 warm.

Glamsterdam is the upgrade that begins on mainnet on 26 January 2027. Which rules your node runs is shown in the *Node* panel under *Hardfork*: \`Amsterdam\` are the new ones.`,
        widget: program(`
PUSH 0 SLOAD POP        ; cold
PUSH 0 SLOAD POP        ; warm
PUSH20 0x2222222222222222222222222222222222222222 BALANCE POP
PUSH20 0x2222222222222222222222222222222222222222 BALANCE POP`),
        check: { question: 'Total gas, including the base cost?', key: 'gas', hint: 'PUSH0 and POP cost 2 each, PUSH20 costs 3.' },
      },
      {
        title: 'Writing storage, and refunds',
        text: `\`SSTORE\` is priced by what changes:

| write to a cold slot | gas | since Glamsterdam |
| --- | --- | --- |
| zero → non-zero | 22,100 | 110,020 |
| non-zero → other non-zero | 5,000 | 12,100 |
| unchanged value | 2,200 | 2,100 |

A second write to an already modified slot costs 100. Restoring a slot to zero earns a **refund**, capped at one fifth of the gas used. Here the slot goes 0 → 1 → 0: the refund would be 19,900 but the cap trims it.

Since Glamsterdam, 97,920 of the 110,020 gas are for **new state**: 1,530 for each of the 64 bytes that a slot adds to what every node has to keep. As nothing stays here, they come back in full, and only the rest falls under the cap.`,
        widget: program(`
PUSH 1 PUSH 0 SSTORE    ; a new slot
PUSH 0 PUSH 0 SSTORE    ; 100, earns a refund`),
      },
      {
        title: 'Cheap and costly operations',
        text: `Arithmetic is cheap (\`ADD\` 3, \`MUL\` 5). \`EXP\` adds 50 per byte of the exponent, \`KECCAK256\` costs 30 plus 6 per word hashed, and memory grows quadratically.`,
        widget: program(`
PUSH 0xff PUSH 2 EXP POP        ; 10 + 50 * 1
PUSH 0xffff PUSH 2 EXP POP      ; 10 + 50 * 2
PUSH 32 PUSH 0 KECCAK256 POP    ; 30 + 6, plus one word of memory
PUSH 1 PUSH 0x4000 MSTORE       ; memory expansion`),
      },
    ],
  },
  {
    id: 'gas-patterns', topic: 'Opcodes and gas', title: 'Gas patterns in loops',
    summary: 'The same result from three implementations, measured on chain.',
    steps: [
      {
        title: 'Cache storage, use calldata',
        text: `\`SumNaive\` reads and writes \`total\` in every iteration and copies its input to memory. \`SumCached\` reads the calldata directly, accumulates on the stack and writes storage once. \`SumUnchecked\` also drops overflow checks, which is only safe if overflow is impossible.

Each contract is freshly deployed and receives the array \`[1, 2, …, n]\`. Change n and compare.`,
        widget: { kind: 'compare', contracts: ['SumNaive', 'SumCached', 'SumUnchecked'], length: 50 },
        check: { question: 'Which contract uses the least gas?', key: 'cheapest' },
      },
    ],
  },
  {
    id: 'delegatecall', topic: 'Delegatecall and proxies', title: 'Delegatecall',
    summary: 'Run another contract\'s code on your own storage.',
    steps: [
      {
        title: 'call versus delegatecall',
        text: `\`CALL\` runs the target's code against the **target's** storage, with you as \`msg.sender\`.

\`DELEGATECALL\` runs the target's code against **your** storage and keeps the original \`msg.sender\` and \`msg.value\`. Proxies use it to keep state while swapping the logic contract.

Run both and compare which slots move.`,
        widget: {
          kind: 'contract',
          setup: [{ deploy: 'Logic', as: 'logic' }, { deploy: 'Proxy', as: 'proxy' }],
          calls: [
            { title: 'viaCall(7)', on: 'proxy', fn: 'viaCall', args: ['$logic', '7'] },
            { title: 'viaDelegatecall(9)', on: 'proxy', fn: 'viaDelegatecall', args: ['$logic', '9'] },
          ],
          watch: [
            { label: 'Proxy number', on: 'proxy', slot: '0' },
            { label: 'Proxy lastCaller', on: 'proxy', view: 'lastCaller' },
            { label: 'Logic number', on: 'logic', slot: '0' },
            { label: 'Logic lastCaller', on: 'logic', view: 'lastCaller' },
          ],
        },
        check: { question: 'Run viaDelegatecall(9). What is the Proxy number afterwards?', key: 'Proxy number' },
      },
      {
        title: 'Storage collisions',
        text: `Delegated code addresses storage by **slot number**, not by name. If the proxy and logic contracts declare different variables in the same slot, the logic silently overwrites the wrong one.

\`Proxy\` and \`Logic\` share a layout on purpose. Real proxies keep their own fields, such as the implementation address, at pseudo-random slots (EIP-1967) so they cannot collide.`,
      },
    ],
  },
  {
    id: 'reentrancy', topic: 'Vulnerabilities', title: 'Reentrancy',
    summary: 'Drain a bank that pays before it updates its books, then run the same attack on the fix.',
    steps: [
      {
        title: 'The attack',
        text: `\`VulnerableBank.withdraw\` sends ether **before** zeroing the balance. Sending ether to a contract runs its \`receive\` function, which calls \`withdraw\` again while the books still show a deposit.

A victim has deposited 5 ether. The attacker deposits 1. The call graph shows how often control bounces back.`,
        widget: bankWidget('VulnerableBank'),
        check: { question: 'What is the bank balance after the attack, in wei?', key: 'Bank balance' },
      },
      {
        title: 'Checks, effects, interactions',
        text: `\`SafeBank\` updates its state **before** the external call. The attacker can still re-enter, but its balance is already zero, so it gets nothing extra.

A reentrancy guard (a lock flag) is the other common defence, and it also covers cross-function re-entry.`,
        widget: bankWidget('SafeBank'),
        check: { question: 'What is the bank balance after the same attack, in wei?', key: 'Bank balance', hint: 'You may write it as "5 ether".' },
      },
    ],
  },
  {
    id: 'tx-origin', topic: 'Vulnerabilities', title: 'Phishing through tx.origin',
    summary: 'A harmless-looking claim() empties the caller\'s wallet.',
    steps: [
      {
        title: 'The trap',
        text: `\`tx.origin\` is the account that signed the transaction; \`msg.sender\` is whoever called *this* contract. \`OriginWallet\` checks \`tx.origin\`, so any contract its owner calls can act as the owner.

Account 0 owns the wallet. Account 1 deployed \`FakeAirdrop\`. Account 0 is tricked into calling \`claim\`.`,
        widget: {
          kind: 'contract',
          setup: [
            { deploy: 'OriginWallet', as: 'wallet' },
            { on: 'wallet', value: '10 ether' },
            { deploy: 'FakeAirdrop', as: 'airdrop', from: 1 },
          ],
          calls: [{ title: 'Owner claims the airdrop', on: 'airdrop', fn: 'claim', args: ['$wallet'] }],
          watch: [{ label: 'Wallet balance', on: 'wallet', balance: true }],
        },
        check: { question: 'What is left in the wallet, in wei?', key: 'Wallet balance' },
      },
      {
        title: 'The fix',
        text: `\`SenderWallet\` checks \`msg.sender\`. The same airdrop now reaches \`send\` as the airdrop contract, not as the owner, and reverts.`,
        widget: {
          kind: 'contract',
          setup: [
            { deploy: 'SenderWallet', as: 'wallet' },
            { on: 'wallet', value: '10 ether' },
            { deploy: 'FakeAirdrop', as: 'airdrop', from: 1 },
          ],
          calls: [{ title: 'Owner claims the airdrop', on: 'airdrop', fn: 'claim', args: ['$wallet'] }],
          watch: [{ label: 'Wallet balance', on: 'wallet', balance: true }],
        },
        check: { question: 'Success or revert?', key: 'status' },
      },
    ],
  },
  {
    id: 'foundry-testing', topic: 'Foundry testing', title: 'Testing techniques',
    summary: 'Unit, fuzz, invariant, cheatcode and fork tests on the starter vault.',
    steps: [
      {
        title: 'Unit tests',
        text: `A test is a Solidity function whose name starts with \`test\`. \`setUp\` runs before each one on a fresh state. Assertions such as \`assertEq\` fail the test.

These experiments run \`forge test\` in the open project.`,
        widget: { kind: 'forge', sample: 'starter', requires: 'test/Vault.t.sol', commands: [{ title: 'Run unit tests', args: ['test', '--match-contract', 'VaultTest', '--match-test', '^test_'] }] },
      },
      {
        title: 'Cheatcodes',
        text: `\`vm\` is a special address that changes the test environment: \`vm.prank\` sets the next caller, \`vm.deal\` sets a balance, \`vm.expectRevert\` and \`vm.expectEmit\` assert what the next call does.

With \`-vvvv\` Forge prints the full call trace, cheatcodes included.`,
        widget: { kind: 'forge', sample: 'starter', requires: 'test/Vault.t.sol', commands: [{ title: 'Trace one test', args: ['test', '--match-test', 'test_DepositUpdatesBalance', '-vvvv'] }] },
      },
      {
        title: 'Fuzz tests',
        text: `A test with parameters is **fuzzed**: Forge calls it with many generated inputs and shrinks any failure to a small counterexample. \`bound\` maps an input into a valid range instead of discarding runs.`,
        widget: { kind: 'forge', sample: 'starter', requires: 'test/Vault.t.sol', commands: [{ title: 'Fuzz 1,000 runs', args: ['test', '--match-test', 'testFuzz', '--fuzz-runs', '1000'] }] },
      },
      {
        title: 'Invariant tests',
        text: `An \`invariant_\` function must hold after **any sequence** of calls. Forge drives random calls into target contracts; a *handler* bounds them so the sequences stay meaningful.`,
        widget: { kind: 'forge', sample: 'starter', requires: 'test/Vault.t.sol', commands: [{ title: 'Run invariants', args: ['test', '--match-contract', 'VaultInvariants'] }] },
      },
      {
        title: 'Fork tests',
        text: `A fork test runs against a copy of a live chain, fetched lazily over RPC. The starter's test skips itself when no fork is configured; append \`--fork-url\` with your own endpoint to run it against mainnet.`,
        widget: { kind: 'forge', sample: 'starter', requires: 'test/Fork.t.sol', commands: [{ title: 'Run the fork test', args: ['test', '--match-contract', 'ForkTest'] }] },
      },
    ],
  },
  {
    id: 'tx-lifecycle', topic: 'Transactions and consensus', title: 'Life of a transaction',
    summary: 'Hold a transaction in the mempool, then mine it.',
    steps: [
      {
        title: 'Pending, then mined',
        text: `A signed transaction is first only a message in a node's **mempool**: it has a hash but no block and no receipt. A block producer includes it, executes it and the node can then serve its **receipt**.

Anvil normally mines immediately. This experiment turns automine off, sends a transfer, lets you inspect the pool, then mines and restores automine.`,
        widget: { kind: 'lifecycle' },
        check: { question: 'How many transactions are pending before you mine?', key: 'pending' },
      },
      {
        title: 'Read the chain',
        text: `The nonce counts the transactions an account has sent. It orders them and prevents replay.`,
        widget: { kind: 'cast', commands: [
          { title: 'Nonce of account 0', args: ['nonce', '$account0', '--rpc-url', '$rpc'] },
          { title: 'Latest block', args: ['block', 'latest', '--rpc-url', '$rpc'] },
          { title: 'Pool status', args: ['rpc', 'txpool_status', '--rpc-url', '$rpc'] },
        ] },
      },
    ],
  },
  {
    id: 'consensus', topic: 'Transactions and consensus', title: 'Consensus fundamentals',
    summary: 'Proof of stake, fork choice, justification and finality.',
    steps: [
      {
        title: 'Proposing and voting',
        text: `A mined block is not yet permanent. In proof of stake, time is divided into **slots**; one validator proposes a block per slot and others **attest** to the head they see.

Fork choice follows the branch with the most attesting stake. Once at least **two thirds** of all stake vote for a checkpoint it is *justified*; a justified checkpoint followed by a justified child is *finalised* and cannot be reverted without destroying a third of the stake.`,
        widget: { kind: 'consensus' },
      },
      {
        title: 'When finality stalls',
        text: `With more than a third of stake offline, no checkpoint can gather two thirds. Blocks keep coming, but nothing is finalised. Try the "40% offline" and "Partition, then heal" scenarios in the model, then watch a real reorganisation on Anvil there.`,
        widget: { kind: 'consensus' },
      },
    ],
  },
  {
    id: 'amm', topic: 'DeFi mechanics', title: 'Constant-product AMM',
    summary: 'x·y = k, fees and price impact on a real pool.',
    steps: [
      {
        title: 'Price comes from the reserves',
        text: `\`Amm\` holds two tokens with reserves \`x\` and \`y\` and prices trades so that \`x · y\` does not decrease. The spot price is \`y / x\`.

The pool starts with 100 WETH and 200,000 USD and charges 0.30%.

\`out = in·0.997·y / (x + in·0.997)\``,
        widget: ammWidget(['1 ether']),
        check: { question: 'Swap 1 WETH. Does k grow, shrink or stay the same?', key: 'k change', hint: 'grows, shrinks or same' },
      },
      {
        title: 'Price impact',
        text: `The bigger the trade relative to the reserves, the worse the average price: the curve bends. Compare a 1 WETH swap with a 50 WETH swap. \`minOut\` is the trader's protection against a price that moves before the transaction lands.`,
        widget: ammWidget(['1 ether', '50 ether']),
      },
    ],
  },
  {
    id: 'lending', topic: 'DeFi mechanics', title: 'Lending and liquidation',
    summary: 'Health factor, a price drop and a liquidation.',
    steps: [
      {
        title: 'Health factor',
        text: `\`Lending\` lets you borrow up to 75% of your collateral's value. The **health factor** is \`collateral value × 0.8 / debt\`; below 1 anyone may repay debt and seize collateral at a 5% bonus.

Account 1 deposited 10 WETH at a price of 2,000 and borrowed 14,000 USD. Drop the price, then liquidate from account 0.`,
        widget: {
          kind: 'contract',
          setup: [
            { deploy: 'Token', as: 'weth', args: ['Wrapped Ether', 'WETH'] },
            { deploy: 'Token', as: 'usd', args: ['Dollar', 'USD'] },
            { deploy: 'Oracle', as: 'oracle', args: ['2000e18'] },
            { deploy: 'Lending', as: 'lending', args: ['$weth', '$usd', '$oracle', '0.05e18'] },
            { on: 'weth', fn: 'mint', args: ['$account1', '10e18'] },
            { on: 'usd', fn: 'mint', args: ['$lending', '100000e18'] },
            { on: 'usd', fn: 'mint', args: ['$account0', '100000e18'] },
            { on: 'usd', fn: 'approve', args: ['$lending', '100000e18'] },
            { on: 'weth', fn: 'approve', args: ['$lending', '10e18'], from: 1 },
            { on: 'lending', fn: 'deposit', args: ['10e18'], from: 1 },
            { on: 'lending', fn: 'borrow', args: ['14000e18'], from: 1 },
          ],
          calls: [
            { title: 'Set price', on: 'oracle', fn: 'setPrice', args: ['1700e18'] },
            { title: 'Liquidate', on: 'lending', fn: 'liquidate', args: ['$account1', '7000e18'] },
          ],
          watch: [
            { label: 'Health factor', on: 'lending', view: 'healthFactor', args: ['$account1'], unit: 'wad' },
            { label: 'Collateral', on: 'lending', view: 'collateralOf', args: ['$account1'], unit: 'wad' },
            { label: 'Debt', on: 'lending', view: 'debtOf', args: ['$account1'], unit: 'wad' },
          ],
        },
        check: { question: 'Press Liquidate first, before Set price. Success or revert?', key: 'status' },
      },
    ],
  },
  ...ETHEREUM,
  ...ACCOUNTS,
]

function ammWidget(sizes: string[]): Widget {
  return {
    kind: 'contract',
    setup: [
      { deploy: 'Token', as: 'weth', args: ['Wrapped Ether', 'WETH'] },
      { deploy: 'Token', as: 'usd', args: ['Dollar', 'USD'] },
      { deploy: 'Amm', as: 'amm', args: ['$weth', '$usd', '30'] },
      { on: 'weth', fn: 'mint', args: ['$account0', '1000e18'] },
      { on: 'usd', fn: 'mint', args: ['$account0', '2000000e18'] },
      { on: 'weth', fn: 'approve', args: ['$amm', '1000e18'] },
      { on: 'usd', fn: 'approve', args: ['$amm', '2000000e18'] },
      { on: 'amm', fn: 'addLiquidity', args: ['100e18', '200000e18'] },
    ],
    calls: sizes.map((s) => ({ title: `Swap ${s.replace(' ether', '')} WETH`, on: 'amm', fn: 'swap', args: ['true', s, '0'] })),
    watch: [
      { label: 'Reserve WETH', on: 'amm', view: 'reserve0', unit: 'wad' },
      { label: 'Reserve USD', on: 'amm', view: 'reserve1', unit: 'wad' },
      { label: 'Spot price', on: 'amm', view: 'spotPrice', unit: 'wad' },
      { label: 'Your USD', on: 'usd', view: 'balanceOf', args: ['$account0'], unit: 'wad' },
    ],
  }
}
