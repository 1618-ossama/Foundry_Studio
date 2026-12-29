import { classOf, type Finding } from './sec-merge'

/** Why a finding matters, how it goes wrong, and the usual fix. Forge's own message and link cover the rest. */
export interface Explanation { why: string; exploit: string; fix: string; demo?: 'reentrancy' | 'origin' }

export const EXPLANATIONS: Record<string, Explanation> = {
  'reentrancy-eth': {
    why: 'Ether is sent before the contract has updated its own books. Sending ether hands control to the receiver.',
    exploit: 'The receiver is a contract whose `receive` calls back in. The old balance is still recorded, so it is paid again and again until the ether runs out.',
    fix: 'Update state first, call out last (checks, effects, interactions). Add a reentrancy guard where several functions share the state.',
    demo: 'reentrancy',
  },
  'reentrancy-no-eth': {
    why: 'State is updated after a call to another contract, which can call back before the update.',
    exploit: 'No ether has to move: a token hook or callback re-enters and acts on the stale state, for example to mint or vote twice.',
    fix: 'Move the state change before the external call, or add a reentrancy guard.',
    demo: 'reentrancy',
  },
  'reentrancy-events': {
    why: 'An event is emitted after an external call, so a re-entrant call can make events appear out of order.',
    exploit: 'The contract itself is unharmed, but indexers and bridges that trust the order of logs can be misled.',
    fix: 'Emit the event before the external call.',
  },
  'arbitrary-send-eth': {
    why: 'The destination of an ether transfer comes from the caller.',
    exploit: 'If the check in front of it can be satisfied or bypassed, an attacker names their own address and takes the balance.',
    fix: 'Restrict who may call it with `msg.sender`, or let users withdraw only their own balance.',
    demo: 'origin',
  },
  'arbitrary-send-erc20': {
    why: '`transferFrom` takes its `from` address from the caller.',
    exploit: 'Anyone who has approved this contract can be named as `from`, and their tokens moved without their consent.',
    fix: 'Use `msg.sender` as `from`, or check a signature or permission of the owner.',
  },
  'tx-origin': {
    why: '`tx.origin` is whoever signed the transaction, not whoever is calling this contract.',
    exploit: 'The owner is lured into calling a harmless-looking contract. It calls this one, and the check passes because the owner did sign.',
    fix: 'Compare `msg.sender` instead.',
    demo: 'origin',
  },
  'controlled-delegatecall': {
    why: '`delegatecall` runs foreign code on this contract’s own storage and balance, and the target is not fixed.',
    exploit: 'An attacker passes a contract of their own, which overwrites the owner slot or sends everything away.',
    fix: 'Only delegate to an immutable or allow-listed address.',
  },
  'delegatecall-loop': {
    why: '`msg.value` stays the same in every `delegatecall` of a payable function.',
    exploit: 'One payment is counted once per iteration, so a single ether buys several.',
    fix: 'Do not delegate in a loop from payable functions, or track what has been spent.',
  },
  'msg-value-loop': {
    why: '`msg.value` is read inside a loop, but the ether arrived only once.',
    exploit: 'Each iteration treats the same payment as new.',
    fix: 'Read it once, and subtract what each iteration uses.',
  },
  'erc20-unchecked-transfer': {
    why: 'Some tokens report failure by returning `false` instead of reverting.',
    exploit: 'The transfer fails, the contract carries on, and credits a deposit that never arrived.',
    fix: 'Use a wrapper such as `SafeERC20`, or require the returned value.',
  },
  'unchecked-call': {
    why: 'A low-level call returns whether it succeeded, and that result is ignored.',
    exploit: 'A failed payment is recorded as paid.',
    fix: 'Check the returned flag and revert if it is false.',
  },
  'unused-return': {
    why: 'A call returns a value that is never looked at.',
    exploit: 'If it signals an error or a changed amount, the contract continues with a wrong assumption.',
    fix: 'Use the value, or make it explicit that it does not matter.',
  },
  'divide-before-multiply': {
    why: 'Solidity division drops the remainder, and a later multiplication magnifies the loss.',
    exploit: 'Small amounts round to nothing. Someone who chooses the amounts can pay less than they should, or avoid a fee.',
    fix: 'Multiply first, divide last. Decide on purpose which side rounding favours.',
  },
  'missing-zero-check': {
    why: 'An address is stored or paid without checking that it is not zero.',
    exploit: 'Usually an accident rather than an attack: a forgotten argument makes the zero address the owner, or burns the funds.',
    fix: 'Require `address != address(0)` where a zero address makes no sense.',
  },
  'weak-prng': {
    why: 'Block data is used as a source of randomness.',
    exploit: 'The block producer influences it, and any contract can compute the same value in the same transaction and only play when it wins.',
    fix: 'Use a verifiable random function or a commit-reveal scheme.',
  },
  'block-timestamp': {
    why: 'A decision depends on `block.timestamp`, which the block producer chooses within limits.',
    exploit: 'Around a deadline, the producer can tip the comparison their way.',
    fix: 'Fine for hours and days. Do not use it for randomness or decisions within seconds.',
  },
  'unsafe-typecast': {
    why: 'Casting to a smaller type cuts off the high bits without an error.',
    exploit: 'A huge value becomes a small one: a limit check passes on the full value and the truncated one is stored, or the reverse.',
    fix: 'Check the range first, or use a library such as `SafeCast`.',
  },
  'incorrect-shift': {
    why: 'In assembly the shift amount comes first: `shl(bits, value)`. The operands look swapped.',
    exploit: 'The result is almost always zero or garbage, so masks and permissions built on it do not hold.',
    fix: 'Swap the operands.',
  },
  'incorrect-exp': {
    why: '`^` is exclusive or in Solidity, not a power.',
    exploit: '`10^18` is 24. Amounts and limits are off by orders of magnitude.',
    fix: 'Write `10**18` or `1e18`.',
  },
  'encode-packed-collision': {
    why: '`abi.encodePacked` with several dynamic values does not record where one ends.',
    exploit: '`("a", "bc")` and `("ab", "c")` give the same hash, so a signature or key for one is valid for the other.',
    fix: 'Use `abi.encode`.',
  },
  ecrecover: {
    why: '`ecrecover` returns the zero address for an invalid signature instead of reverting, and accepts two forms of each signature.',
    exploit: 'If the expected signer is unset, that is zero, any garbage passes. The second form gets around “already used” checks.',
    fix: 'Reject the zero address and high `s` values, or use an ECDSA library.',
  },
  'uninitialized-state': {
    why: 'A state variable is read but nothing in the contract ever writes it.',
    exploit: 'It is always zero. An owner check against it locks everyone out; a limit of zero blocks everything.',
    fix: 'Initialise it, or remove it. A false alarm if a proxy’s implementation writes it.',
  },
  'locked-ether': {
    why: 'The contract accepts ether but has no way to send it out.',
    exploit: 'Whatever is sent in is lost for good.',
    fix: 'Add a withdrawal, or do not accept ether.',
  },
  'calls-loop': {
    why: 'External calls are made in a loop.',
    exploit: 'One recipient that reverts makes the whole loop fail, so nobody is paid.',
    fix: 'Let each recipient withdraw their share.',
  },
  'return-bomb': {
    why: 'The return data of an untrusted call is copied to memory whatever its size.',
    exploit: 'The callee returns megabytes, and the copy uses up the caller’s gas, even if the failure was meant to be tolerated.',
    fix: 'Limit the copied size in assembly, or do not copy it.',
  },
  'incorrect-modifier': {
    why: 'A path through a modifier neither runs the function (`_`) nor reverts.',
    exploit: 'The function silently does nothing and returns zero, which a caller can take for success.',
    fix: 'Revert on every path that does not reach `_`.',
  },
  rtlo: {
    why: 'The source contains a character that reverses the direction of text.',
    exploit: 'What a reviewer reads differs from what is compiled.',
    fix: 'Remove it, and be suspicious of where the code came from.',
  },
  'missing-events-access-control': {
    why: 'Ownership or a role changes without an event.',
    exploit: 'A takeover goes unnoticed by monitoring.',
    fix: 'Emit an event with the old and new holder.',
  },
}

/** What is known about something a scanner reports, under whichever of its names. */
export const explained = (f: Finding): Explanation | undefined => f.sources.map((s) => EXPLANATIONS[s.id] ?? EXPLANATIONS[classOf(s.id)]).find(Boolean)
