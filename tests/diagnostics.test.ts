import { test } from 'node:test'
import assert from 'node:assert/strict'
import { report } from '../src/diagnostics.ts'
import type { Session } from '../src/session.ts'

test('diagnostic export drops opaque text even inside known fields', () => {
  Object.assign(globalThis, { __VERSION__: 'test' })
  const input = {
    startRequest: 'private-request-body',
    startUrl: 'https://example.invalid/private-join',
    joinResponse: { http: 500, requestId: 'private-request-id', elapsedMs: 12, body: 'private-raw-response' },
    phase: 'private-phase',
    config: { appId: 'private-app', vocabularyScope: 'private-scope' },
    vocabulary: { keywords: ['private-keyword'], context: 'private-context' },
    firstNoCaptions: {
      time: 10000,
      source: 'en-US',
      target: 'private-language',
      stats: {
        RTC: 'CONNECTED',
        RTM: 'private-reason',
        subscription: 'Active',
        messages: 0,
        bytes: 5000,
        appId: 'private-app',
        uid: 87654321,
        channel: 'private-channel',
        agent: 'private-agent',
      },
    },
    stats: {
      appId: 'private-app',
      uid: 87654321,
      channel: 'private-channel',
      agent: 'private-agent',
      reason: 'private-reason',
      startError: 'PrivateWord',
      startReason: 'private-error',
      startHttp: 503,
      stopHttp: 204,
      remote: 'private-state',
      filter: 'private-filter',
      sdk: 'private-build',
      rms: '0.14500',
      peak: '0.2600',
      original: 7,
      messages: 14,
      publication: 'Published',
      translation: 'private-caption',
      bps: Infinity,
      RTC: 'CONNECTED',
    },
    events: ['Listening', 'private-device', 'Control start · private-error'].map((text, time) => ({
      text,
      time,
    })),
  } as unknown as Session
  const raw = report(input)
  assert.ok(!raw.includes('private-') && !raw.includes('PrivateWord') && !raw.includes('87654321'))
  const data = JSON.parse(raw)
  assert.equal(data.phase, 'Unknown')
  assert.deepEqual(data.firstNoCaptions, {
    at: new Date(10000).toISOString(),
    source: 'en-US',
    stats: { RTC: 'CONNECTED', subscription: 'Active', messages: 0, bytes: 5000 },
  })
  assert.deepEqual(
    data.events.map((event: { state: string }) => event.state),
    ['Listening'],
  )
  assert.deepEqual(data.stats, {
    startHttp: 503,
    stopHttp: 204,
    rms: '0.14500',
    peak: '0.2600',
    original: 7,
    messages: 14,
    publication: 'Published',
    RTC: 'CONNECTED',
  })
  Object.assign(input.stats, { startError: 'INVALID_ARGUMENT', startReason: 'Invalid request parameters.' })
  const safe = JSON.parse(report(input)).stats
  assert.equal(safe.startError, 'INVALID_ARGUMENT')
  assert.equal(safe.startReason, 'Invalid request parameters.')
})
