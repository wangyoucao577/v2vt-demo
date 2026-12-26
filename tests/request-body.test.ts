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
    let capturedUrl = ''
    let calls = 0
    const secret = 'fixture-credential'
    const config = JSON.stringify({
      path: '/api/sample/v1/projects',
      properties: {
        llm: { model: 'fixture-model', temperature: 0.3, api_key: secret },
        advanced_features: { enable_debug: false },
        parameters: { cascading_graph: 'fixture-graph', data_channel: 'rtc', preset: 'fixture-preset' },
      },
    })
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      calls++
      assert.ok(snapshot, 'Capture must precede the network request')
      outbound = String(init.body)
      assert.equal(snapshot, redactRequest(JSON.parse(outbound)))
      assert.equal(capturedUrl, url)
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
      async (body, url) => {
        snapshot = body
        capturedUrl = url
      },
    )
    assert.equal(calls, 1)
    assert.ok(result.rejected)
    assert.ok(!snapshot.includes(secret), 'Snapshot leaked a credential')
    const api = engine === 'stt' ? '/api/speech-to-text/v1/projects/' : '/api/sample/v1/projects/'
    assert.equal(capturedUrl, 'https://api.agora.io' + api + 'fixture-app/join')
    const body = JSON.parse(snapshot)
    assert.equal(body.name, engine === 'stt' ? run.channel : run.name)
    if (engine === 'stt') {
      assert.deepEqual(body.languages, ['auto'])
      assert.equal(body.maxIdleTime, 30)
      assert.equal(body.rtcConfig.enableJsonProtocol, true)
      assert.equal(body.rtcConfig.pubBotToken, '[REDACTED]')
      assert.deepEqual(body.translateConfig.languages, [{ source: 'auto', target: ['zh-CN'] }])
      assert.deepEqual(body.keywords, ['fixture-vocabulary'])
      assert.equal(body.rtcConfig.channelName, run.channel)
      assert.equal(body.rtcConfig.pubBotUid, String(run.agent))
      assert.deepEqual(body.rtcConfig.subscribeAudioUids, [String(run.uid)])
      assert.ok(!('properties' in body))
    } else {
      assert.equal(body.properties.channel, run.channel)
      assert.equal(body.properties.agent_rtc_uid, String(run.agent))
      assert.equal(body.properties.token, '[REDACTED]')
      assert.equal(body.properties.enable_string_uid, false)
      assert.equal(body.properties.idle_timeout, 120)
      assert.equal(body.properties.asr.language, 'auto')
      assert.equal(body.properties.translation.language, 'zh-CN')
      assert.equal(body.properties.translation.context, 'fixture-context')
      assert.deepEqual(body.properties.translation.terms, [
        { source: 'fixture-source', target: 'fixture-target' },
      ])
      assert.deepEqual(body.properties.asr.keywords, ['fixture-vocabulary'])
      assert.equal(body.properties.llm.model, 'fixture-model')
      assert.equal(body.properties.llm.api_key, '[REDACTED]')
      assert.equal(body.properties.llm.temperature, 0.3)
      assert.deepEqual(body.properties.tts, { enable: false })
      assert.deepEqual(body.properties.parameters, {
        data_channel: 'rtc',
        preset: 'fixture-preset',
      })
      assert.ok(!('cascading_graph' in JSON.parse(outbound).properties.parameters))
    }
  })
}

test('V2VT omits graph-only parameters and an empty llm from both the wire body and snapshot', async (t) => {
  let sent: Record<string, any> | undefined
  let snapshot = ''
  const config = JSON.stringify({
    path: '/api/sample/v1/projects',
    properties: { parameters: { cascading_graph: 'v2vt' }, llm: {} },
  })
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    sent = JSON.parse(String(init.body))
    return Response.json({ agent_id: 'fixture-agent', status: 'RUNNING' })
  })
  const result = await request(
    'join',
    { ...run, engine: 'v2vt' },
    'fixture-app',
    'fixture-token',
    config,
    undefined,
    async (body) => {
      snapshot = body
    },
  )
  assert.equal(result.id, 'fixture-agent')
  assert.ok(sent)
  for (const body of [sent, JSON.parse(snapshot)]) {
    assert.ok(!('parameters' in body.properties))
    assert.ok(!('llm' in body.properties))
    assert.equal(body.properties.asr.language, run.source)
    assert.equal(body.properties.translation.language, run.target)
  }
  assert.equal(JSON.parse(config).properties.parameters.cascading_graph, 'v2vt')
})

test('credential names are masked recursively without modifying ordinary parameters or large arrays', () => {
  const ordinary = {
    languages: ['en-US', 'fixture-language'],
    llm: {},
    keywords: ['fixture-word'],
    parameters: { cascading_graph: 'fixture-graph', data_channel: 'rtc', model: 'fixture-model' },
    prompt: 'fixture-prompt',
    context: 'fixture-context',
    terms: [{ source: 'A', target: 'B' }],
    channel: 'fixture-channel',
    uid: 123,
    appId: 'fixture-app',
    max_tokens: 4096,
    token_type: 'fixture-type',
    enableTokenRenewal: true,
    'custom.param': 'fixture-custom',
    values: Array.from({ length: 1200 }, (_, i) => 'item-' + i),
  }
  assert.deepEqual(JSON.parse(redactRequest(ordinary)), ordinary)
  const fields = [
    'key',
    'API_KEY',
    'apikey',
    'accesskeyid',
    'appcertificate',
    'pubbottoken',
    'api-key',
    'apiKey',
    'accessKeyId',
    'pubBotToken',
    'rtcToken',
    'token',
    'refresh_token',
    'clientSecret',
    'secret',
    'privateKey',
    'appCertificate',
    'password',
    'passwd',
    'passphrase',
    'credentials',
    'Authorization',
    'Cookie',
  ]
  for (const field of fields) {
    const safe = JSON.parse(
      redactRequest({
        ...ordinary,
        nested: [{ [field]: 'fixture-credential', keywords: ['fixture-word'] }],
      }),
    )
    assert.equal(safe.nested[0][field], '[REDACTED]', field)
    assert.deepEqual(safe.nested[0].keywords, ordinary.keywords)
    delete safe.nested
    assert.deepEqual(safe, ordinary)
  }
})
