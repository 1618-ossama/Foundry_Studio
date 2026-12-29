// name | stack inputs | stack outputs | base gas | description
const TABLE = `
00 STOP||| 0|Halts execution successfully
01 ADD|a b|a+b|3|Addition modulo 2^256
02 MUL|a b|a*b|5|Multiplication modulo 2^256
03 SUB|a b|a-b|3|Subtraction modulo 2^256
04 DIV|a b|a/b|5|Unsigned division; dividing by zero gives 0
05 SDIV|a b|a/b|5|Signed division
06 MOD|a b|a%b|5|Unsigned remainder
07 SMOD|a b|a%b|5|Signed remainder
08 ADDMOD|a b N|(a+b)%N|8|Modular addition without intermediate overflow
09 MULMOD|a b N|(a*b)%N|8|Modular multiplication without intermediate overflow
0a EXP|a e|a**e|10|Exponentiation; +50 gas per exponent byte
0b SIGNEXTEND|b x|y|5|Extends the sign bit of a (b+1)-byte integer
10 LT|a b|a<b|3|Unsigned less-than
11 GT|a b|a>b|3|Unsigned greater-than
12 SLT|a b|a<b|3|Signed less-than
13 SGT|a b|a>b|3|Signed greater-than
14 EQ|a b|a==b|3|Equality
15 ISZERO|a|a==0|3|1 if the top item is zero
16 AND|a b|a&b|3|Bitwise AND
17 OR|a b|a\\b|3|Bitwise OR
18 XOR|a b|a^b|3|Bitwise XOR
19 NOT|a|~a|3|Bitwise NOT
1a BYTE|i x|y|3|Extracts byte i, counting from the most significant
1b SHL|shift v|v<<shift|3|Shift left
1c SHR|shift v|v>>shift|3|Logical shift right
1d SAR|shift v|v>>shift|3|Arithmetic shift right
1e CLZ|x|n|5|Counts leading zero bits (Osaka)
20 KECCAK256|offset size|hash|30|Hashes a memory range; +6 gas per word
30 ADDRESS||address|2|Address whose storage is active
31 BALANCE|address|wei|100|Balance; 2600 gas if the account is cold
32 ORIGIN||address|2|Outermost transaction signer. Never use it for authorization
33 CALLER||address|2|Immediate caller (msg.sender)
34 CALLVALUE||wei|2|Wei sent with this call (msg.value)
35 CALLDATALOAD|i|word|3|Reads 32 bytes of calldata from offset i
36 CALLDATASIZE||size|2|Calldata length in bytes
37 CALLDATACOPY|dst src size||3|Copies calldata into memory
38 CODESIZE||size|2|Length of the running code
39 CODECOPY|dst src size||3|Copies running code into memory
3a GASPRICE||wei|2|Effective gas price
3b EXTCODESIZE|address|size|100|Code size of an account; 2600 if cold
3c EXTCODECOPY|address dst src size||100|Copies another account's code to memory
3d RETURNDATASIZE||size|2|Size of the last call's return data
3e RETURNDATACOPY|dst src size||3|Copies the last call's return data to memory
3f EXTCODEHASH|address|hash|100|Hash of an account's code; 2600 if cold
40 BLOCKHASH|number|hash|20|Hash of one of the 256 most recent blocks
41 COINBASE||address|2|Block's fee recipient
42 TIMESTAMP||seconds|2|Block timestamp
43 NUMBER||number|2|Block number
44 PREVRANDAO||value|2|Beacon-chain randomness of the previous block
45 GASLIMIT||gas|2|Block gas limit
46 CHAINID||id|2|Chain id
47 SELFBALANCE||wei|5|Own balance, cheaper than BALANCE
48 BASEFEE||wei|2|Block base fee
49 BLOBHASH|i|hash|3|Versioned hash of blob i
4a BLOBBASEFEE||wei|2|Blob base fee
50 POP|a||2|Discards the top item
51 MLOAD|offset|word|3|Reads a memory word; may expand memory
52 MSTORE|offset word||3|Writes a memory word; may expand memory
53 MSTORE8|offset byte||3|Writes one memory byte
54 SLOAD|slot|word|100|Reads storage; 2100 on first access in a transaction
55 SSTORE|slot word||100|Writes storage; up to 22100 for a cold zero to non-zero write
56 JUMP|pc||8|Jumps to a JUMPDEST
57 JUMPI|pc cond||10|Jumps if cond is non-zero
58 PC||pc|2|Current program counter
59 MSIZE||size|2|Highest memory offset touched so far
5a GAS||gas|2|Gas remaining after this instruction
5b JUMPDEST|||1|Marks a valid jump target
5c TLOAD|slot|word|100|Reads transient storage
5d TSTORE|slot word||100|Writes transient storage; cleared after the transaction
5e MCOPY|dst src size||3|Copies memory to memory
5f PUSH0||0|2|Pushes zero
a0 LOG0|offset size||375|Emits a log without topics
a1 LOG1|offset size t1||750|Emits a log with 1 topic
a2 LOG2|offset size t1 t2||1125|Emits a log with 2 topics
a3 LOG3|offset size t1 t2 t3||1500|Emits a log with 3 topics
a4 LOG4|offset size t1 t2 t3 t4||1875|Emits a log with 4 topics
f0 CREATE|value offset size|address|32000|Deploys a contract from init code in memory
f1 CALL|gas to value inOff inSize outOff outSize|ok|100|Calls an account; +2600 cold, +9000 with value
f2 CALLCODE|gas to value inOff inSize outOff outSize|ok|100|Deprecated predecessor of DELEGATECALL
f3 RETURN|offset size||0|Halts and returns memory
f4 DELEGATECALL|gas to inOff inSize outOff outSize|ok|100|Runs another account's code on this storage, keeping caller and value
f5 CREATE2|value offset size salt|address|32000|Deploys to an address derived from salt and code
fa STATICCALL|gas to inOff inSize outOff outSize|ok|100|Call that forbids state changes
fd REVERT|offset size||0|Undoes state changes, returns data, refunds remaining gas
fe INVALID|||0|Consumes all gas and reverts
ff SELFDESTRUCT|address||5000|Sends the balance; only deletes code in the creating transaction
`

export interface OpInfo { code: number; name: string; inputs: string[]; outputs: string[]; gas: number; doc: string; push: number }

export const OPCODES = new Map<number, OpInfo>()
export const BY_NAME = new Map<string, OpInfo>()
const add = (o: OpInfo) => {
  OPCODES.set(o.code, o)
  BY_NAME.set(o.name, o)
}
for (const line of TABLE.trim().split('\n')) {
  const [head, i, o, gas, doc] = line.split('|')
  const words = (s: string) => s.replace('\\', '|').split(' ').filter(Boolean)
  add({ code: parseInt(head.slice(0, 2), 16), name: head.slice(3), inputs: words(i), outputs: words(o), gas: Number(gas), doc, push: 0 })
}
for (let n = 1; n <= 32; n++) add({ code: 0x5f + n, name: `PUSH${n}`, inputs: [], outputs: ['value'], gas: 3, doc: `Pushes ${n} byte${n > 1 ? 's' : ''} from code`, push: n })
for (let n = 1; n <= 16; n++) {
  add({ code: 0x7f + n, name: `DUP${n}`, inputs: [], outputs: ['copy'], gas: 3, doc: `Duplicates stack item ${n}`, push: 0 })
  add({ code: 0x8f + n, name: `SWAP${n}`, inputs: [], outputs: [], gas: 3, doc: `Swaps the top with stack item ${n + 1}`, push: 0 })
}

export type OpClass = 'storage' | 'call' | 'memory' | 'flow' | 'stack' | 'compute' | 'env' | 'log'
export function opClass(name: string): OpClass {
  if (/^(SLOAD|SSTORE|TLOAD|TSTORE)$/.test(name)) return 'storage'
  if (/CALL$|CALLCODE|^CREATE|SELFDESTRUCT/.test(name)) return 'call'
  if (/^(MLOAD|MSTORE8?|MCOPY|MSIZE)$|COPY$/.test(name)) return 'memory'
  if (/^(JUMP|JUMPI|JUMPDEST|PC|STOP|RETURN|REVERT|INVALID)$/.test(name)) return 'flow'
  if (/^(PUSH|DUP|SWAP|POP)/.test(name)) return 'stack'
  if (/^LOG/.test(name)) return 'log'
  return (BY_NAME.get(name)?.code ?? 0) <= 0x20 ? 'compute' : 'env'
}
