// Bitcoin scripts, run one operation at a time by the interpreter in crates/core/src/script.rs.
import { create } from 'zustand'
import { call } from '../backend'
import { errText } from '../lib/format'
import { openPanel } from '../store'
import { sats, type RawTx } from './bitcoin-model'
import { ask } from './bitcoin-state'

export interface Step { offset: number; op: string; data: string | null; executed: boolean; /** Missing in the rest of a run that is too long to record. */ stack: string[] | null; alt: string[] | null; note: string; error?: string }
export interface Phase { name: string; script: string; asm: string; start: string[]; steps: Step[] }
export interface ScriptRun { ok: boolean; error: { code: string; message: string } | null; /** Valid in a block, but nodes would not pass it on. */ policy?: { code: string; message: string } | null; truncated?: boolean; phases: Phase[] }
export interface Request { scriptSig: string; scriptPubKey: string; witness: string[]; value: number }

export const PHASES: Record<string, { title: string; text: string }> = {
  scriptSig: { title: 'Unlocking script', text: 'Comes with the input. It leaves data on the stack for the locking script.' },
  scriptPubKey: { title: 'Locking script', text: 'Comes with the coin. It decides who may spend it.' },
  redeemScript: { title: 'Script behind the hash', text: 'The coin only names its hash (P2SH). Now the script itself runs.' },
  witnessScript: { title: 'Witness script', text: 'The coin names a hash. For a single key the script is always this one; otherwise the witness contains it.' },
  tapscript: { title: 'Tapscript', text: 'One of the scripts that the Taproot key commits to.' },
  keyPath: { title: 'Taproot key', text: 'No script at all: one signature for the output key is enough.' },
}

export interface Example { id: string; title: string; text: string; request: Request; try: string }
const none = { witness: [] as string[], value: 0 }
/** Scripts that need no transaction. Those that check signatures come from the chain itself. */
export const EXAMPLES: Example[] = [
  { id: 'sum', title: 'A sum', text: 'The smallest puzzle: whoever knows two numbers that add up to 8 may spend.', request: { ...none, scriptSig: '3 5', scriptPubKey: 'OP_ADD 8 OP_EQUAL' }, try: 'Unlock it with 2 and 6, then with 2 and 7.' },
  { id: 'hash', title: 'A secret', text: 'Only the hash of a word is on the chain. To spend, show the word. The same lock joins payments across two chains and in payment channels.', request: { ...none, scriptSig: "'open sesame'", scriptPubKey: 'OP_SHA256 <41ef4bb0b23661e66301aac36066912dac037827b4ae63a7b1165a5aa93ed4eb> OP_EQUAL' }, try: 'Change one letter of the word.' },
  { id: 'branch', title: 'Two ways to spend', text: 'A condition chooses between two locks. The branch that is not taken is skipped, and still counts for the size of the transaction.', request: { ...none, scriptSig: '7 OP_1', scriptPubKey: 'OP_IF 7 OP_EQUAL OP_ELSE 9 OP_EQUAL OP_ENDIF' }, try: 'Take the other branch: 9 and OP_0.' },
  { id: 'trap', title: 'Anyone can spend this', text: 'A script without a signature protects nothing: whoever sees the answer waiting to be mined can take the coin with it.', request: { ...none, scriptSig: '', scriptPubKey: 'OP_1' }, try: 'Lock it with OP_RETURN instead: then nobody can spend it.' },
]

interface State { request: Request; /** The transaction it comes from, which its signatures are for. */ from: { txid: string; input: number; params?: unknown } | null; run: ScriptRun | null; at: number; busy: boolean; error: string | null }
export const useScript = create<State>(() => ({ request: EXAMPLES[0].request, from: null, run: null, at: 0, busy: false, error: null }))
const put = useScript.setState

export const flatten = (r: ScriptRun) => r.phases.flatMap((p, phase) => p.steps.map((s, i) => ({ ...s, phase, before: i ? p.steps[i - 1].stack : p.start })))

async function perform(params: unknown) {
  put({ busy: true, error: null })
  try {
    put({ run: await call<ScriptRun>('script.run', params), at: 0 })
  } catch (e) {
    put({ run: null, error: errText(e) })
  } finally {
    put({ busy: false })
  }
}
export const change = (p: Partial<Request>) => put((s) => ({ request: { ...s.request, ...p }, from: null, run: null, error: null }))
export const show = (e: Example) => { put({ request: e.request, from: null, run: null, error: null }); void run() }
export const run = () => { const { request: r, from } = useScript.getState(); return perform(from?.params ?? { ...r, witness: r.witness.map((w) => w.trim()).filter((w, i, all) => w || i < all.length - 1) }) }

/** Steps through an input of a transaction on the private chain. */
export async function inspect(t: RawTx, input: number) {
  const i = t.vin[input]
  put({
    from: { txid: t.txid, input }, run: null, error: null,
    request: { scriptSig: i.scriptSig?.asm ?? '', scriptPubKey: i.prevout?.scriptPubKey.asm ?? '', witness: i.txinwitness ?? [], value: sats(i.prevout?.value ?? 0) },
  })
  openPanel('btc-script')
  // What the page has of a transaction may lack its raw form.
  const hex = t.hex || (await ask<string>('getrawtransaction', [t.txid, 0]))
  const params = { tx: hex, input, prevouts: t.vin.map((v) => ({ script: v.prevout!.scriptPubKey.hex, value: sats(v.prevout!.value) })) }
  put({ from: { txid: t.txid, input, params } })
  await perform(params)
}

/** Steps through a spend that was never broadcast: the transaction and what it spends. */
export async function follow(t: { txid: string; tx: string; prevouts: { script: string; value: number }[]; scriptPubKey: string; witness: string[] }) {
  const params = { tx: t.tx, input: 0, prevouts: t.prevouts }
  put({ from: { txid: t.txid, input: 0, params }, run: null, error: null, request: { scriptSig: '', scriptPubKey: t.scriptPubKey, witness: t.witness, value: t.prevouts[0].value } })
  openPanel('btc-script')
  await perform(params)
}
