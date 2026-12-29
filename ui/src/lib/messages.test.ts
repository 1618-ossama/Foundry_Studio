import { expect, test } from 'vitest'
import { add, type Message, type MessageKind, type Toast } from './messages'

const fill = (all: [MessageKind, string, string?][]) =>
  all.reduce((s, [kind, text, topic], id) => add(s, { id, at: id, kind, text, topic }), { toasts: [] as Toast[], messages: [] as Message[] })
const texts = (all: Message[]) => all.map((m) => `${m.text}${m.times > 1 ? ` x${m.times}` : ''}`)

test('errors wait behind newer messages, others do not', () => {
  const s = fill([['error', 'a'], ['info', 'b'], ['error', 'c'], ['info', 'd'], ['info', 'e'], ['note', 'f']])
  expect(texts(s.toasts)).toEqual(['a', 'c', 'd', 'e', 'f'])
  expect(texts(s.messages)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
})

test('one that happens again is counted and stays the one on screen', () => {
  const s = fill([['error', 'a'], ['error', 'b'], ['error', 'a'], ['error', 'a']])
  expect(texts(s.toasts)).toEqual(['b', 'a x3'])
  expect(s.toasts[1].id).toBe(0)
  expect(s.toasts[1].at).toBe(3)
  // In the list, only what came in a row is one entry.
  expect(texts(s.messages)).toEqual(['a', 'b', 'a x2'])
})

test('a newer one about the same thing takes the place of the last', () => {
  const s = fill([['error', 'first', 'build'], ['error', 'other'], ['error', 'second', 'build']])
  expect(texts(s.toasts)).toEqual(['other', 'second'])
  expect(texts(s.messages)).toEqual(['first', 'other', 'second'])
})

test('the last fifty can be read again', () => {
  const s = fill(Array.from({ length: 60 }, (_, i) => ['info', `m${i}`]))
  expect([s.messages.length, s.messages[0].text, s.messages[49].text]).toEqual([50, 'm10', 'm59'])
})
