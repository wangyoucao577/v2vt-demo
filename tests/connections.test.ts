import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connectionState, gapLabel, recordConnection, type Timeline } from '../src/connections.ts'

test('distinguish network, audio and caption outages on an established call', () => {
  assert.equal(connectionState(false, 'RECONNECTING', 'SUSPENDED'), 'offline')
  assert.equal(connectionState(true, 'RECONNECTING', 'CONNECTED'), 'rtc')
  assert.equal(connectionState(true, 'DISCONNECTED', 'CONNECTED'), 'rtc')
  for (const state of ['DISCONNECTED', 'SUSPENDED', 'CONNECTING', 'FAILED']) {
    assert.equal(connectionState(true, 'CONNECTED', state), 'rtm')
    assert.equal(connectionState(true, 'RECONNECTING', state), 'both')
  }
  assert.equal(connectionState(true, 'DISCONNECTING', 'CONNECTED'), undefined)
  assert.equal(connectionState(true, 'CONNECTED', 'IDLE'), undefined)
  assert.equal(connectionState(true, 'CONNECTED', 'CONNECTED'), 'connected')
})

test('overlapping outages share one interval and retain the network cause after partial recovery', () => {
  const record: Timeline = { gaps: [] }
  assert.equal(recordConnection(record, undefined, 1), false)
  assert.equal(recordConnection(record, 'rtc', 10), true)
  assert.equal(recordConnection(record, 'rtc', 20), false)
  assert.equal(recordConnection(record, 'both', 30), true)
  assert.equal(recordConnection(record, 'rtm', 40), false)
  assert.deepEqual(record.gapKinds, ['both'])
  assert.equal(recordConnection(record, 'offline', 50), true)
  assert.equal(recordConnection(record, 'rtc', 60), false)
  assert.deepEqual(record.gaps, [10])
  assert.equal(recordConnection(record, undefined, 70), true)
  assert.equal(recordConnection(record, undefined, 80), false)
  recordConnection(record, 'rtm', 90)
  recordConnection(record, undefined, 100)
  assert.deepEqual(record.gaps, [10, 70, 90, 100])
  assert.deepEqual(record.gapKinds, ['offline', 'rtm'])
})

test('old timestamps and session restarts do not acquire invented disconnect reasons', () => {
  const record: Timeline = { gaps: [10, 20] }
  recordConnection(record, 'resume', 30)
  recordConnection(record, undefined, 40)
  recordConnection(record, 'rtc', 50)
  assert.deepEqual(record.gaps, [10, 20, 30, 40, 50])
  assert.equal(gapLabel(record.gapKinds?.[0]), 'Possible gap')
  assert.equal(gapLabel(record.gapKinds?.[1]), 'Session interrupted')
  assert.equal(gapLabel(record.gapKinds?.[2]), 'RTC audio disconnected')
})
