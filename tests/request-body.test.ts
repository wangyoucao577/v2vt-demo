import assert from 'node:assert/strict'
import { test } from 'node:test'
import { redactRequest } from '../src/request-body.ts'
import { request } from '../worker/provider.ts'
import type { Run } from '../worker/lifecycle.ts'

const run: Run = {
  id: 'fixture',
  name: 'fixture-run',
  channel: 'fixture-channel',
  uid: 12345,
  agent: 67890,
  source: 'auto',
  target: 'zh-CN',
  phase: 'prepared',
  created: 0,
  heartbeat: 0,
}

for (const engine of ['v2vt', 'stt'] as const) {
  test(engine + ' snapshots the exact serialized join body before a failed outbound request', async (t) => {
    let snapshot = ''
    let outbound = ''
    let calls = 0
    const secret = 'fixture-credential'
    const config = JSON.stringify({
      path: '/api/sample/v1/projects',
      properties: {
        llm: { model: 'fixture-model', temperature: 0.3, api_key: secret },
        advanced_features: { enable_debug: false },
      },
    })
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      calls++
      assert.ok(snapshot, 'Capture must precede the network request')
      outbound = String(init.body)
      assert.equal(snapshot, redactRequest(JSON.parse(outbound)))
      return Response.json({}, { status: 400 })
    })
    const result = await request(
      'join',
      { ...run, engine },
      'fixture-app',
      secret,
      config,
      {
        keywords: ['fixture-vocabulary'],
        terms: [{ source: 'fixture-source', target: 'fixture-target' }],
        context: 'fixture-context',
      },
      async (body) => {
        snapshot = body
      },
    )
    assert.equal(calls, 1)
    assert.ok(result.rejected)
    for (const value of [
      secret,
      run.channel,
      run.name,
      String(run.uid),
      String(run.agent),
      'fixture-app',
      'fixture-vocabulary',
      'fixture-context',
      'fixture-model',
      'fixture-source',
    ]) {
      assert.ok(!snapshot.includes(value), 'Snapshot leaked a private value')
    }
    const body = JSON.parse(snapshot)
    assert.equal(body.name, '[REDACTED]')
    if (engine === 'stt') {
      assert.deepEqual(body.languages, ['auto'])
      assert.equal(body.maxIdleTime, 30)
      assert.equal(body.rtcConfig.enableJsonProtocol, true)
      assert.equal(body.rtcConfig.pubBotToken, '[REDACTED]')
      assert.deepEqual(body.translateConfig.languages, [{ source: 'auto', target: ['zh-CN'] }])
      assert.equal(body.keywords, '[REDACTED]')
      assert.ok(!('properties' in body))
    } else {
      assert.equal(body.properties.channel, '[REDACTED]')
      assert.equal(body.properties.token, '[REDACTED]')
      assert.equal(body.properties.enable_string_uid, false)
      assert.equal(body.properties.idle_timeout, 120)
      assert.equal(body.properties.asr.language, 'auto')
      assert.equal(body.properties.translation.language, 'zh-CN')
      assert.equal(body.properties.translation.context, '[REDACTED]')
      assert.equal(body.properties.llm.api_key, '[REDACTED]')
      assert.equal(body.properties.llm.temperature, 0.3)
      assert.deepEqual(body.properties.tts, { enable: false })
    }
  })
}

test('unknown text, nested credentials and untrusted language strings are masked', () => {
  const text = redactRequest({
    languages: ['en-US', 'fixture-private-language'],
    properties: {
      parameters: {
        secret: { private: 1 },
        key: 123,
        url: 'https://example.invalid/private',
        model: 'fixture-text',
        nested: [{ prompt: 'fixture-prompt', flag: true }],
      },
      translation: { language: 'fixture-private-language' },
    },
  })
  const safe = JSON.parse(text)
  assert.deepEqual(safe.languages, ['en-US', '[REDACTED]'])
  assert.equal(safe.properties.parameters.secret, '[REDACTED]')
  assert.equal(safe.properties.parameters.key, '[REDACTED]')
  assert.equal(safe.properties.parameters.nested[0].flag, true)
  assert.doesNotMatch(text, /fixture-|example[.]invalid/)
})
