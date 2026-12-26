import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Row } from '../src/core.ts'
import { canAppend, separator } from '../src/paragraphs.ts'

function row(n: number, text: string, translation = '好的。'): Row {
  const key = JSON.stringify(['user', 'stream', n])
  const caption = { key, order: n, received: n * 1100, final: true }
  return {
    run: 'one',
    order: n,
    id: key,
    key,
    firstAt: caption.received,
    original: { ...caption, side: 'original', language: 'en-US', text },
    translation: { ...caption, side: 'translation', language: 'zh-CN', text: translation },
  }
}

test('short statements and continuations share a bounded paragraph without waiting for the next translation', () => {
  const a = row(1, 'Actually,')
  const b = row(2, 'we need more time.')
  const c = row(3, 'Two weeks.')
  assert.ok(canAppend([a], { ...b, translation: undefined }))
  assert.ok(canAppend([a], { ...b, original: undefined }))
  assert.ok(canAppend([a, b], c))
  assert.ok(!canAppend([a, b, c], row(4, 'Thanks.')))
  assert.ok(!canAppend([a], row(2, 'a'.repeat(50))))
  assert.ok(!canAppend([a], row(2, 'OK.', '长'.repeat(36))))
  assert.ok(!canAppend([a], row(2, 'One.\nTwo.')))
  assert.equal(separator('Hello,', 'world.', 'en-US'), ' ')
  assert.equal(separator('Hello, ', 'world.'), '')
  assert.equal(separator('你好，', '世界。', 'zh-CN'), '')
})

test('break at questions, pauses, conflicts, changes of language or input and unfinished predecessors', () => {
  const a = row(1, 'Yes.')
  const b = row(2, 'Indeed.')
  assert.ok(canAppend([a], b))
  assert.ok(!canAppend([row(1, 'Ready?')], b))
  assert.ok(!canAppend([a], row(2, 'Ready?', '好了吗？')))
  assert.ok(!canAppend([a], row(2, 'Really.', '真的？')))
  assert.ok(!canAppend([a], { ...b, firstAt: 8000 }))
  assert.ok(!canAppend([a], { ...b, firstAt: 100 }))
  assert.ok(!canAppend([{ ...a, translation: { ...a.translation!, received: 3100 } }], b))
  assert.ok(!canAppend([a], { ...b, conflict: true }))
  assert.ok(!canAppend([a], { ...b, segment: 1 }))
  assert.ok(!canAppend([a], { ...b, key: '["user","other",2]' }))
  assert.ok(!canAppend([a], { ...b, key: 'unpaired-3' }))
  assert.ok(!canAppend([a], { ...b, original: { ...b.original!, language: 'fr' } }))
  assert.ok(!canAppend([{ ...a, translation: undefined }], b))
  assert.ok(!canAppend([{ ...a, original: { ...a.original!, final: false } }], b))
})

test('use the speech pause when audio timings are available', () => {
  const a = row(1, 'Well,')
  const b = row(2, 'I agree.')
  a.original!.start = 100
  a.original!.duration = 450
  b.original!.start = 1900
  assert.ok(!canAppend([a], b))
  b.original!.start = 730
  b.firstAt = 8000
  assert.ok(canAppend([a], b))
})

test('a partial turn after a full stop starts a line and cannot move up when completed', () => {
  const a = row(1, 'All right.')
  const b = row(2, 'Friday.', '周五发。')
  assert.ok(!canAppend([a], { ...b, original: undefined }))
  assert.ok(!canAppend([a], { ...b, translation: undefined }))
  assert.ok(!canAppend([a], { ...b, translation: { ...b.translation!, final: false } }))
  assert.ok(canAppend([a], b))
  assert.ok(!canAppend([a], b, new Map([[b.id, null]])))
})

test('a displayed continuation stays with its predecessor across revisions, never across other turns', () => {
  const a = row(1, 'So,')
  const b = row(3, 'are we ready')
  const links = new Map([[b.id, a.id]])
  assert.ok(canAppend([a], { ...b, translation: undefined }))
  for (const revision of [
    row(3, 'are we ready?', '准备好了吗？'),
    row(3, 'are we ready', '准备好了吗？'),
    row(3, 'a'.repeat(49)),
    row(3, 'ready', '好'.repeat(37)),
    { ...b, conflict: true },
  ]) {
    assert.ok(!canAppend([a], revision))
    assert.ok(canAppend([a], revision, links))
  }
  assert.ok(!canAppend([], b, links))
  assert.ok(!canAppend([a, row(2, 'well,')], b, links))
  assert.ok(!canAppend([a], { ...b, segment: 1 }, links))
  assert.ok(!canAppend([a], { ...b, run: 'other' }, links))
})
