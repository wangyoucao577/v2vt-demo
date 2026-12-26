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

const columns = { original: 26, translation: 24 }
test('paragraph mode reads leading spaces without changing either language or capping the turn count', () => {
  const rows = [
    row(1, 'Our group has been studying the forest for several years.', '我们已经在这里研究多年。'),
    row(2, ' In the spring, we noticed something unexpected in the nearby garden,', ' 春天，我们发现'),
    row(3, ' and decided to follow', ' 原来花园里的昆虫'),
    row(4, ' the insects', ' 会从这里'),
    row(5, ' all the way home.', ' 一路飞回家。'),
  ]
  const saved = structuredClone(rows)
  for (let i = 1; i < rows.length; i++) assert.ok(canAppend(rows.slice(0, i), rows[i], undefined, columns))
  assert.deepEqual(rows, saved)
  assert.ok(!canAppend([rows[0]], rows[1]))
  assert.ok(!canAppend([rows[0]], row(2, 'In spring.'), undefined, columns))
  assert.ok(canAppend([row(1, 'We need')], row(2, 'more time.'), undefined, columns))
  assert.ok(canAppend([row(1, '好。')], row(2, '  接下来，'), undefined, columns))
  assert.ok(canAppend([rows[0]], { ...rows[1], translation: undefined }, undefined, columns))
  assert.ok(canAppend([rows[0]], { ...rows[1], original: undefined }, undefined, columns))
  assert.equal(separator('End.', '  Two spaces'), '')
  assert.equal(separator('End. ', ' Next'), '')
})

test('paragraph signals yield to explicit breaks, pauses, changes of input and dialogue', () => {
  const a = row(1, 'Our plans changed.')
  const b = row(2, ' We left.')
  for (const next of [
    row(2, ' Still here?'),
    row(2, '\n We left.'),
    row(2, ' We left.', '译文\n换行'),
    { ...b, key: '["user","other",2]' },
    { ...b, segment: 1 },
    { ...b, conflict: true },
    { ...b, original: { ...b.original!, language: 'de-DE' } },
    { ...b, firstAt: 9000 },
  ])
    assert.ok(!canAppend([a], next, undefined, columns))
  assert.ok(!canAppend([row(1, 'Ready?')], row(2, ' Yes.'), undefined, columns))
  assert.ok(!canAppend([{ ...a, original: { ...a.original!, final: false } }], b, undefined, columns))
  const longSpeech = { ...a, firstAt: 0, original: { ...a.original!, received: 10000 } }
  assert.ok(canAppend([longSpeech], { ...b, firstAt: 10300 }, undefined, columns))
  const timed = { ...a, original: { ...a.original!, start: 0, duration: 800 } }
  assert.ok(!canAppend([timed], { ...b, original: { ...b.original!, start: 4000 } }, undefined, columns))
})

test('the reading width guides the next sentence boundary but never moves an existing join', () => {
  const a = row(1, 'a'.repeat(140) + '.')
  const b = row(2, ' Next.')
  assert.ok(canAppend([a], b, undefined, { original: 56, translation: 40 }))
  assert.ok(!canAppend([a], b, undefined, { original: 16, translation: 14 }))
  assert.ok(canAppend([a], b, new Map([[b.id, a.id]]), { original: 16, translation: 14 }))
  assert.ok(!canAppend([a], b, new Map([[b.id, null]]), { original: 56, translation: 40 }))
  assert.ok(canAppend([row(1, 'a'.repeat(90))], b, undefined, { original: 12, translation: 12 }))
})
