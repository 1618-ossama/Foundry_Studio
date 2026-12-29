import { expect, test } from 'vitest'
import { createBridge, parseSend, type BridgeApi } from './bridge'

function bridge(over: Partial<BridgeApi> = {}) {
  const frame = {}
  const posts: any[] = []
  const calls: unknown[][] = []
  const api = Object.fromEntries(['rpc', 'contracts', 'selection', 'openPanel', 'openTx', 'send'].map((n) => [n, async (...a: unknown[]) => (calls.push([n, ...a]), `${n} done`)])) as unknown as BridgeApi
  const on = createBridge({ who: { plugin: 'p', view: 'v' }, frame: () => frame, post: (m) => posts.push(m), api: { ...api, ...over }, onHello: () => {} })
  const say = (data: unknown, source: unknown = frame, origin = 'null') => on({ source, origin, data })
  const hello = () => say({ studio: 1, hello: { plugin: 'p', view: 'v' } })
  return { say, hello, posts, calls }
}

test('only the frame we made is heard', async () => {
  const b = bridge()
  await b.hello()
  const ask = { studio: 1, id: 1, method: 'rpc', params: { method: 'eth_blockNumber' } }
  await b.say(ask, {}) // another window
  await b.say(ask, null)
  await b.say(ask, undefined, 'http://evil.test')
  expect([b.calls, b.posts]).toEqual([[], []])
})

test('a page with an origin is not a sandboxed view', async () => {
  const b = bridge()
  await b.hello()
  await b.say({ studio: 1, id: 1, method: 'selection' }, undefined, 'http://127.0.0.1')
  expect(b.calls).toEqual([])
})

test('nothing works before the view has said who it is, and it cannot be another view', async () => {
  const b = bridge()
  await b.say({ studio: 1, id: 1, method: 'selection' })
  await b.say({ studio: 1, hello: { plugin: 'other', view: 'v' } })
  await b.say({ studio: 1, id: 2, method: 'selection' })
  expect(b.calls).toEqual([])
  await b.hello()
  await b.say({ studio: 1, id: 3, method: 'selection' })
  expect(b.posts).toEqual([{ studio: 1, id: 3, ok: 'selection done' }])
})

test('malformed and unknown requests are refused', async () => {
  const b = bridge()
  await b.hello()
  for (const junk of [null, 'x', 7, {}, { studio: 2, id: 1, method: 'selection' }, { studio: 1, id: 'a', method: 'selection' }, { studio: 1, id: 1 }]) await b.say(junk)
  expect(b.posts).toEqual([])
  const cyclic: any = {}
  cyclic.me = cyclic
  const refused = [
    { method: 'constructor' },
    { method: '__proto__' },
    { method: 'readFile', params: { path: '/etc/passwd' } },
    { method: 'rpc', params: { method: 1 } },
    { method: 'rpc', params: { method: 'eth_call', params: 'x' } },
    { method: 'openTx', params: { hash: '0x12' } },
    { method: 'selection', params: cyclic },
    { method: 'selection', params: { big: 1n } },
    { method: 'selection', params: { pad: 'x'.repeat(200_000) } },
  ]
  for (const [id, r] of refused.entries()) await b.say({ studio: 1, id, ...r })
  expect(b.calls).toEqual([])
  expect(b.posts.map((p) => !!p.error)).toEqual(refused.map(() => true))
})

test('a send carries only a recipient, data and value', () => {
  expect(parseSend({ to: `0x${'ab'.repeat(20)}`, value: '1000', data: '0x1234' })).toEqual({ to: `0x${'ab'.repeat(20)}`, data: '0x1234', value: 1000n })
  expect(parseSend({})).toEqual({ to: undefined, data: undefined, value: 0n })
  for (const bad of [{ from: `0x${'00'.repeat(20)}` }, { gas: '1' }, { to: '0x1' }, { data: 'zz' }, { value: -1 }, { value: '-1' }, { value: '1.5' }, { value: 1 }])
    expect(() => parseSend(bad), JSON.stringify(bad)).toThrow(/send:/)
})

test('a view cannot pile up requests, and a restarted view gets no stale answers', async () => {
  let finish: (v: unknown) => void = () => {}
  const slow = new Promise((r) => (finish = r))
  const b = bridge({ selection: () => slow })
  await b.hello()
  const waiting = Array.from({ length: 32 }, (_, id) => b.say({ studio: 1, id, method: 'selection' }))
  await b.say({ studio: 1, id: 99, method: 'selection' })
  expect(b.posts).toEqual([{ studio: 1, id: 99, error: 'too many requests at once' }])
  await b.hello()
  finish(1)
  await Promise.all(waiting)
  expect(b.posts).toHaveLength(1)
})
