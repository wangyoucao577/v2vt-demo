import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  measure,
  inputStatus,
  emptyInput,
  warning,
  merge,
  captionFrom,
  protectStorage,
  type Caption,
} from '../src/core.ts'
import {
  minutesOnDay,
  canSubmit,
  confirm,
  stopIntent,
  nextDeadline,
  type Run,
} from '../worker/lifecycle.ts'

const run = (): Run => ({
  id: 'a',
  channel: 'unit',
  name: 'example',
  uid: 1,
  agent: 2,
  source: 'en-US',
  phase: 'prepared',
  created: 1,
  heartbeat: 1,
})
const item: Caption = {
  side: 'translation',
  key: '7',
  order: 7,
  text: 'Initial',
  received: 1,
  revision: 1,
  final: false,
}
test('capture is not permission, silence is not a missing callback', () => {
  const f = { ...emptyInput(), frames: 10, context: 'running', lastFrame: 900 }
  assert.equal(inputStatus(f, 1000), 'Zero samples')
  assert.equal(inputStatus(f, 5000), 'No new samples')
  assert.equal(inputStatus({ ...f, muted: true }, 1000), 'Input muted')
  assert.equal(inputStatus({ ...f, ended: true }, 1000), 'Track ended')
  const m = measure(new Float32Array([-0.5, 0.5, 0, 0]))
  assert.equal(m.nonzero, 2)
  assert.ok(Math.abs(m.level - Math.sqrt(0.125)) < 0.0001)
  assert.equal(inputStatus({ ...f, ...m }, 1000), 'Sound detected')
})
test('diagnose upstream and delivery separately', () => {
  const e = { loudSince: 1000, sent: 2000, received: 0, original: 0, translation: 0 }
  assert.match(warning(10000, e), /stalled/)
  assert.match(warning(10000, { ...e, sent: 9500 }), /no captions/)
  assert.match(warning(10000, { ...e, sent: 9500, received: 9900, original: 9900 }), /no translation/)
  assert.equal(warning(10000, { ...e, loudSince: 0 }), '')
})
test('keep the upload and caption deadlines separate from connection setup', () => {
  const live = { loudSince: 22000, sent: 0, received: 0, original: 0, translation: 0 }
  assert.equal(warning(22200, live), '')
  assert.equal(warning(25999, live), '')
  assert.match(warning(26000, live), /upload stalled/)
  assert.equal(warning(29999, { ...live, sent: 29900 }), '')
  assert.match(warning(30000, { ...live, sent: 29900 }), /no captions/)
  assert.equal(warning(30000, { ...live, sent: 29900, received: 29900 }), '')
})
test('translation first, later revisions, duplicates and stale snapshots', () => {
  const a = merge('one', undefined, item).row
  const b = merge('one', a, { ...item, side: 'original', text: 'Source', final: true }).row
  const end = { ...item, revision: 2, text: 'Final', final: true }
  const c = merge('one', b, end).row
  assert.equal(c.id, a.id)
  assert.equal(c.original?.text, 'Source')
  assert.equal(c.translation?.text, 'Final')
  assert.equal(merge('one', c, item).action, 'stale')
  assert.equal(merge('one', c, end).action, 'duplicate')
  assert.equal(merge('one', c, { ...end, text: 'Other' }).action, 'conflict')
  assert.notEqual(a.id, merge('two', undefined, item).row.id)
  assert.throws(() => merge('two', a, item))
})
test('different turns preserve repeated phrases, missing identities are not paired', () => {
  const base = { text: 'Same', object: 'user.transcription', user_id: '10' }
  const a = captionFrom({ ...base, turn_id: 0 })!
  const b = captionFrom({ ...base, turn_id: 1 })!
  assert.notEqual(a.key, b.key)
  assert.equal(a.final, false)
  assert.notEqual(captionFrom(base)?.key, captionFrom(base)?.key)
  assert.equal(captionFrom({ ...base, text: '' }), undefined)
  assert.equal(captionFrom({ object: 'unknown', text: 'test' }), undefined)
})
test('10 minute write grace, independent 2 MiB cap and recovery', () => {
  assert.equal(protectStorage(0, 100, 599999), false)
  assert.equal(protectStorage(0, 100, 600000), true)
  assert.equal(protectStorage(1, 2097152, 2), true)
  assert.equal(protectStorage(undefined, 0, 900000), false)
})
test('retries and stop-before-join do not submit twice', () => {
  const r = run()
  assert.equal(canSubmit(r, 30), true)
  stopIntent(r, 55)
  assert.equal(canSubmit(r, 65), false)
  assert.equal(r.phase, 'cancelled')
  r.phase = 'submitting'
  assert.equal(canSubmit(r, 100), false)
})
test('only a terminal observation for this agent confirms a stop', () => {
  const r = run()
  r.phase = 'running'
  r.agentId = 'agent-1'
  r.submitted = 10
  stopIntent(r, 120)
  stopIntent(r, 150)
  assert.equal(r.requested, 120)
  assert.equal(confirm(r, { id: 'agent-1', state: 'STOPPING' }, 200), false)
  assert.equal(confirm(r, { id: 'agent-2', state: 'STOPPED' }, 210), false)
  assert.equal(confirm(r, { id: 'agent-1', state: 'STOPPED' }, 220), true)
  assert.equal(r.confirmed, 220)
})
test('lease and maximum time have independent deadlines', () => {
  const r = run()
  r.submitted = 100
  assert.equal(nextDeadline(r), 60001)
  r.heartbeat = 560000
  assert.equal(nextDeadline(r), 565100)
})
test('Beijing midnight, concurrency and duplicate stop reports', () => {
  const now = Date.parse('2026-12-19T00:03:00+08:00')
  const a = {
    ...run(),
    agentId: 'a',
    submitted: now - 240000,
    started: now - 240000,
    stopped: now - 60000,
  }
  const b = { ...a, agentId: 'b', started: now - 180000, stopped: now - 120000 }
  assert.deepEqual(minutesOnDay([a, b, a], now), { minutes: 3, unknown: 0 })
})
