export interface Field {
  key: string
  label: string
  placeholder?: string
  optional?: boolean
  /** Passed as `flag value`; a check passes the flag alone. Without it the value is positional. */
  flag?: string
  /** A list is split into several arguments, honouring quotes. */
  kind?: 'list' | 'check' | 'select' | 'secret'
  options?: string[]
}
export interface Command {
  id: string
  group: string
  cmd: string[]
  summary: string
  fields: Field[]
  /** Needs a node: `--rpc-url` is added. */
  node?: boolean
}

const value = (placeholder: string, label = 'Value'): Field => ({ key: 'value', label, placeholder })
const sig = (placeholder: string, label = 'Signature'): Field => ({ key: 'sig', label, placeholder })
const args: Field = { key: 'args', label: 'Arguments', placeholder: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8 100', kind: 'list', optional: true }
const block: Field = { key: 'block', label: 'Block', placeholder: 'latest', optional: true }
const atBlock: Field = { ...block, flag: '--block' }
const who = (label = 'Address'): Field => ({ key: 'who', label, placeholder: '0x…' })
const txHash: Field = { key: 'hash', label: 'Transaction hash', placeholder: '0x…' }
const json: Field = { key: 'json', label: 'JSON output', flag: '--json', kind: 'check' }
const unit = (label: string): Field => ({ key: 'unit', label, kind: 'select', options: ['ether', 'gwei', 'wei'] })
const sender: Field = { key: 'from', label: 'From', placeholder: '0x…', optional: true, flag: '--from' }
const payment: Field = { key: 'pay', label: 'Value', placeholder: '1ether', optional: true, flag: '--value' }

const c = (group: string, name: string, summary: string, fields: Field[], node = false): Command => ({ id: name, group, cmd: name.split(' '), summary, fields, node })

export const COMMANDS: Command[] = [
  c('Conversions', 'to-wei', 'Amount in a unit to wei', [value('1.5', 'Amount'), unit('Unit of the amount')]),
  c('Conversions', 'from-wei', 'Wei to a larger unit', [value('1000000000000000000', 'Wei'), unit('Convert to')]),
  c('Conversions', 'to-hex', 'Number to hexadecimal', [value('255', 'Number')]),
  c('Conversions', 'to-dec', 'Number in any base to decimal', [value('0xff', 'Number')]),
  c('Conversions', 'format-bytes32-string', 'String to bytes32', [value('hello', 'String')]),

  c('Hashing', 'keccak', 'Keccak-256 of text or hex', [value('hello world', 'Data')]),
  c('Hashing', 'sig', 'Function selector', [sig('transfer(address,uint256)')]),
  c('Hashing', 'sig-event', 'Event topic 0', [sig('Transfer(address,address,uint256)', 'Event signature')]),
  c('Hashing', 'index', 'Storage slot of a mapping entry', [
    { key: 'type', label: 'Key type', placeholder: 'address' }, { key: 'k', label: 'Key', placeholder: '0x…' }, { key: 'slot', label: 'Mapping slot', placeholder: '0' },
  ]),
  c('Hashing', 'namehash', 'ENS namehash', [value('vitalik.eth', 'Name')]),

  c('ABI', 'abi-encode', 'Encode arguments without selector', [sig('f(address,uint256)'), args, { key: 'packed', label: 'Packed encoding', flag: '--packed', kind: 'check' }]),
  c('ABI', 'calldata', 'Encode a call with selector', [sig('transfer(address,uint256)'), args]),
  c('ABI', 'decode-calldata', 'Decode calldata with its selector', [sig('transfer(address,uint256)'), { key: 'data', label: 'Calldata', placeholder: '0xa9059cbb…' }]),
  c('ABI', 'decode-abi', 'Decode return data or raw arguments', [
    sig('balanceOf(address)(uint256)'), { key: 'data', label: 'Data', placeholder: '0x…' }, { key: 'input', label: 'Decode as input (no selector in data)', flag: '--input', kind: 'check' },
  ]),

  c('Chain', 'block', 'Block header and transactions', [block, json], true),
  c('Chain', 'tx', 'Transaction by hash', [txHash, json], true),
  c('Chain', 'receipt', 'Receipt of a transaction', [txHash, json], true),
  c('Chain', 'balance', 'Account balance in wei', [who(), atBlock, { key: 'ether', label: 'Show in ether', flag: '--ether', kind: 'check' }], true),
  c('Chain', 'nonce', 'Account nonce', [who(), atBlock], true),
  c('Chain', 'code', 'Runtime bytecode', [who(), atBlock], true),
  c('Chain', 'storage', 'Raw storage slot', [who(), { key: 'slot', label: 'Slot', placeholder: '0' }, atBlock], true),
  c('Chain', 'logs', 'Search event logs', [
    { key: 'sig', label: 'Event signature or topic', placeholder: 'Deposited(address indexed account, uint256 amount)', optional: true },
    { key: 'address', label: 'Emitting address', placeholder: '0x…', optional: true, flag: '--address' },
    { key: 'fromBlock', label: 'From block', placeholder: '0 (default: latest only)', optional: true, flag: '--from-block' },
    { key: 'toBlock', label: 'To block', placeholder: 'latest', optional: true, flag: '--to-block' },
  ], true),
  c('Chain', 'call', 'Read-only call', [who('To'), sig('balanceOf(address)(uint256)'), args, sender, payment, atBlock], true),
  c('Chain', 'estimate', 'Gas estimate', [who('To'), { ...sig('deposit()'), optional: true }, args, sender, payment], true),
  c('Chain', 'run', 'Replay a transaction with its trace', [txHash], true),
  c('Chain', 'gas-price', 'Current gas price in wei', [], true),

  c('Wallet and addresses', 'wallet address', 'Address of a private key', [{ key: 'key', label: 'Private key (test keys only)', placeholder: '0x…', kind: 'secret', flag: '--private-key' }]),
  c('Wallet and addresses', 'compute-address', 'CREATE address from deployer and nonce', [who('Deployer'), { key: 'nonce', label: 'Nonce', placeholder: '0', flag: '--nonce' }]),
  c('Wallet and addresses', 'create2', 'CREATE2 address from salt and init code', [
    { key: 'deployer', label: 'Deployer', placeholder: '0x4e59b44847b379578588920cA78FbF26C0B4956C', flag: '--deployer' },
    { key: 'salt', label: 'Salt (32 bytes)', placeholder: '0x0000…0001', flag: '--salt' },
    { key: 'initHash', label: 'Init code hash', placeholder: '0x… (or give init code)', optional: true, flag: '--init-code-hash' },
    { key: 'init', label: 'Init code', placeholder: '0x…', optional: true, flag: '--init-code' },
  ]),
]

/** Splits like a shell would for quoting and escapes only: nothing is expanded or executed. */
export function splitArgs(text: string): string[] {
  const out: string[] = []
  let word = ''
  let started = false
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) quote = ''
      else if (ch === '\\' && quote === '"' && /["\\]/.test(text[i + 1] ?? '')) word += text[++i]
      else word += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      started = true
    } else if (ch === '\\' && i + 1 < text.length) {
      const next = text[++i]
      if (next !== '\n') {
        word += next
        started = true
      }
    } else if (/\s/.test(ch)) {
      if (started) out.push(word)
      word = ''
      started = false
    } else {
      word += ch
      started = true
    }
  }
  if (quote) throw new Error(`Unclosed ${quote} quote`)
  if (started) out.push(word)
  return out
}

export const quoteArg = (a: string) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)

export function buildArgs(cmd: Command, values: Record<string, string>): { args: string[]; missing: string[] } {
  const flags: string[] = []
  const positional: string[] = []
  const missing: string[] = []
  for (const f of cmd.fields) {
    const raw = values[f.key] ?? (f.kind === 'select' ? f.options![0] : '')
    if (f.kind === 'check') {
      if (raw) flags.push(f.flag!)
    } else if (!raw.trim()) {
      if (!f.optional) missing.push(f.label)
    } else if (f.kind === 'list') positional.push(...splitArgs(raw))
    else {
      const v = f.key === 'value' ? raw : raw.trim()
      if (f.flag) flags.push(f.flag, v)
      else positional.push(v)
    }
  }
  // `--` keeps negative numbers from being read as flags.
  const guard = positional.some((p) => p.startsWith('-')) ? ['--'] : []
  return { args: [...cmd.cmd, ...flags, ...guard, ...positional], missing }
}

/** The same as SECRET_FLAGS in crates/core/src/process.rs. */
const SECRET = ['--private-key', '--private-keys', '--mnemonic', '--password', '--etherscan-api-key', '--jwt-secret', '--mnemonic-passphrase']
/** The command with `instead` where a secret stands. */
export const hidden = (args: string[], instead = '•••') => ['cast', ...args.map((a, i) => {
  const flag = SECRET.find((f) => a.startsWith(`${f}=`))
  if (flag) return `${flag}=${instead}`
  const secret = SECRET.includes(args[i - 1]) || (['wallet', 'w'].includes(args[0]) && /^(0x)?[0-9a-f]{64}$/i.test(a))
  return secret ? instead : quoteArg(a)
})].join(' ')
