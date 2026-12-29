export interface Example { name: string; asm: string; calldata?: string }

export const EXAMPLES: Example[] = [
  { name: 'Arithmetic', asm: `; (2 + 3) * 7, returned as one word
PUSH 3
PUSH 2
ADD
PUSH 7
MUL
PUSH 0
MSTORE
PUSH 32
PUSH 0
RETURN` },
  { name: 'Loop with labels', asm: `; sum of 1..5, stack is [sum, i]
PUSH 0
PUSH 5
loop:
  DUP1 ISZERO @done JUMPI
  DUP1 SWAP2 ADD SWAP1   ; sum += i
  PUSH 1 SWAP1 SUB       ; i -= 1
  @loop JUMP
done:
  POP
  PUSH 0 MSTORE
  PUSH 32 PUSH 0 RETURN` },
  { name: 'Storage: cold and warm', asm: `; the first access to a slot is cold, later ones are warm
PUSH 1  PUSH 0  SSTORE   ; cold, zero to non-zero
PUSH 2  PUSH 0  SSTORE   ; warm, already written
PUSH 0  SLOAD   POP      ; warm read
PUSH 7  SLOAD   POP      ; cold read
STOP` },
  { name: 'Memory expansion', asm: `; the same MSTORE costs more the further it reaches
PUSH 1  PUSH 0       MSTORE
PUSH 2  PUSH 0x400   MSTORE
PUSH 3  PUSH 0x4000  MSTORE
MSIZE
PUSH 0  MSTORE
PUSH 32 PUSH 0 RETURN` },
  { name: 'Mapping slot (KECCAK256)', asm: `; balances[msg.sender] += 100, with the mapping at slot 3
CALLER  PUSH 0   MSTORE    ; key
PUSH 3  PUSH 32  MSTORE    ; mapping slot
PUSH 64 PUSH 0   KECCAK256
DUP1 SLOAD
PUSH 100 ADD
SWAP1 SSTORE
STOP` },
  { name: 'Revert', asm: `; a write that is undone because the call reverts
PUSH 1  PUSH 0  SSTORE
CALLVALUE  @paid  JUMPI
PUSH 42  PUSH 0  MSTORE
PUSH 32  PUSH 0  REVERT
paid:
  STOP` },
]

/** 1-based source line of each instruction, mirroring how `assemble` reads tokens. */
export function asmLines(src: string): number[] {
  const tokens = src.split('\n').flatMap((l, i) => l.replace(/(;|\/\/).*$/, '').trim().split(/\s+/).filter(Boolean).map((t) => ({ t, line: i + 1 })))
  const out: number[] = []
  for (let i = 0; i < tokens.length; i++) {
    out.push(tokens[i].line)
    if (/^push([1-9]\d*)?$/i.test(tokens[i].t)) i++
  }
  return out
}
