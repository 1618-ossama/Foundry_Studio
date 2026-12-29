import { Hash } from '../components/ui'
import { int, short } from '../lib/format'
import { ambiguous } from '../lib/names'
import type { Call } from './tests-model'

const contractOf = (x: Call) => x.contract_name?.split(':').pop()

/** What a call of a sequence goes to: forge gives two instances of one contract the same name. */
export function Target({ call, calls }: { call: Call; calls: Call[] }) {
  const name = contractOf(call)
  if (!name) return <b><Hash value={call.addr} /></b>
  const named = Object.fromEntries(calls.flatMap((x) => (x.addr && contractOf(x) ? [[x.addr.toLowerCase(), { name: contractOf(x)! }]] : [])))
  return <><b>{name}</b>{call.addr && ambiguous(named, call.addr) && <span className="name-address"> {short(call.addr)}</span>}</>
}

/** The calls of a sequence, with the names and arguments forge decoded. */
export function Sequence({ calls }: { calls: Call[] }) {
  return (
    <ol className="tests-steps">
      {calls.map((x, i) => (
        <li key={i}>
          <span className="tests-no">{i + 1}</span>
          <div>
            <div className="tests-wrap mono">
              <Target call={x} calls={calls} />.{x.func_name ?? x.calldata.slice(0, 10)}({x.args ?? ''})
            </div>
            <div className="muted tests-wrap">
              from <Hash value={x.sender} />
              {x.value && BigInt(x.value) > 0n && ` · ${BigInt(x.value)} wei`}
              {Number(x.warp) > 0 && ` · after ${int(BigInt(x.warp!))} s`}
              {Number(x.roll) > 0 && ` · after ${int(BigInt(x.roll!))} blocks`}
            </div>
          </div>
        </li>
      ))}
    </ol>
  )
}
