import { Miniflare, Response as LocalResponse } from 'miniflare'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readBuild, verifyRelease } from '../tools/release-checks.ts'
import { checkSdkStartup } from './sdk-startup.mjs'

test('packaged Worker isolates static access, health checks, and per-identity API state', async () => {
  const key = () => randomBytes(16).toString('hex')
  const keys = await generateKeyPair('RS256')
  const pub = await exportJWK(keys.publicKey)
  const issuer = 'https://fixture.cloudflareaccess.com'
  const host = 'tingyi.sandbox.workers.dev'
  const audience = key()
  const create = (claims) =>
    new SignJWT({ type: 'app', ...claims })
      .setIssuedAt()
      .setIssuer(issuer)
      .setAudience(audience)
      .setExpirationTime('2m')
      .setProtectedHeader({ alg: 'RS256', kid: 'sandbox' })
      .sign(keys.privateKey)
  const owner = await create({ sub: 'one', email: 'owner@example.org' })
  const testClient = await create({ sub: '', common_name: 'test-client' })
  const health = await create({ sub: '', common_name: 'health-client' })
  const stranger = await create({ sub: 'two', email: 'other@example.org' })
  const certificate = key()
  const build = await readBuild('dist')
  let remoteCalls = 0
  const options = {
    host: '127.0.0.1',
    port: 0,
    compatibilityDate: '2026-06-01',
    compatibilityFlags: ['nodejs_compat'],
    modules: true,
    script: await readFile('.wrangler/check/index.js', 'utf8'),
    bindings: {
      ACCESS_EMAIL: 'owner@example.org',
      ACCESS_ISSUER: issuer,
      ACCESS_AUD: audience,
      SITE_HOST: host,
      VERSION: { id: 'fixture-version' },
      HEALTH_CLIENT_ID: 'health-client',
      TEST_CLIENT_ID: 'test-client',
      LOCAL_GUARD: 'unused',
      AGORA_APP_ID: key(),
      AGORA_APP_CERTIFICATE: certificate,
      ENABLE_AGENT: 'yes',
      SERVICE_PROFILE: JSON.stringify({
        path: '/api/example/v1/projects',
        properties: {},
        pairs: [
          ['en-US', 'zh-CN'],
          ['auto', 'zh-CN'],
        ],
      }),
    },
    durableObjects: { RUNS: { className: 'Session', useSQLite: true } },
    serviceBindings: {
      ASSETS: async (request) => {
        if (
          ['Cookie', 'Authorization', 'Cf-Access-Jwt-Assertion'].some((key) => request.headers.has(key))
        )
          return new LocalResponse(null, { status: 400 })
        const path = new URL(request.url).pathname
        if (path === '/')
          return new LocalResponse(build.html, { headers: { 'content-type': 'text/html' } })
        if (!build.assets.includes(path)) return new LocalResponse(null, { status: 404 })
        return new LocalResponse(await build.readAsset(path), {
          headers: { 'content-type': path.endsWith('.css') ? 'text/css' : 'application/javascript' },
        })
      },
    },
    outboundService: async (req) => {
      if (req.url === issuer + '/cdn-cgi/access/certs')
        return LocalResponse.json({ keys: [{ ...pub, kid: 'sandbox', alg: 'RS256' }] })
      remoteCalls++
      return new LocalResponse(null, { status: 503 })
    },
  }
  const mf = new Miniflare(options)
  const base = 'https://' + host
  const call = (path, jwt, data, origin = base) =>
    mf.dispatchFetch(base + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        'X-Local-Guard': 'unused',
        'Cf-Access-Jwt-Assertion': jwt ?? '',
        'X-TingYi': '1',
        'Content-Type': 'application/json',
        Origin: origin,
      },
      body: data ? JSON.stringify(data) : undefined,
    })
  try {
    await verifyRelease(
      (path, authenticated, method) =>
        call(path, authenticated ? health : '', method === 'POST' ? {} : undefined),
      'fixture-version',
      build,
    )
    assert.equal((await call('/')).status, 403)
    assert.equal((await call('/api/health')).status, 403)
    assert.equal((await call('/assets/demo.js', stranger)).status, 403)
    assert.equal((await call('/', owner)).status, 200)
    assert.equal((await call('/api/health', health)).status, 200)
    assert.equal((await call('/api/config', health, {})).status, 403)
    assert.equal((await call('/api/config', owner, {}, 'https://other.example')).status, 403)
    const config = await (await call('/api/config', owner, {})).json()
    assert.ok(!Object.hasOwn(config, 'appId'))
    const detail = await (await call('/api/config?diagnostics=1', owner, {})).json()
    assert.ok(detail.appId === options.bindings.AGORA_APP_ID)
    assert.deepEqual(config.pairs, [
      ['en-US', 'zh-CN'],
      ['auto', 'zh-CN'],
    ])
    const auto = { id: key(), source: 'auto', target: 'zh-CN' }
    assert.equal((await call('/api/prepare', owner, auto)).status, 200)
    assert.equal((await call('/api/stop', owner, { id: auto.id, epoch: 1 })).status, 200)
    const spec = { id: key(), source: 'en-US', target: 'zh-CN' }
    assert.equal((await call('/api/prepare', health, spec)).status, 403)
    const ticket = await (await call('/api/prepare', owner, spec)).json()
    assert.ok(ticket.rtc?.startsWith('007') && ticket.rtm?.startsWith('007'))
    assert.ok(!JSON.stringify(ticket).includes(certificate))
    assert.equal((await call('/api/status', testClient, { id: spec.id })).status, 404)
    assert.equal((await call('/api/status', owner, { id: spec.id })).status, 200)
    assert.equal((await call('/api/stop', owner, { id: spec.id, epoch: 1 })).status, 200)
    assert.equal(remoteCalls, 0)
    await githubChecks(mf, options, base, build, owner)
  } finally {
    await mf.dispose()
  }
})

async function githubChecks(mf, options, base, build, accessJwt) {
  const keys = await generateKeyPair('RS256')
  const pub = await exportJWK(keys.publicKey)
  const issuer = 'https://token.actions.githubusercontent.com'
  const signing = randomBytes(32).toString('hex')
  let account = { id: 42 }
  let sttBody
  let leaves = 0
  let joins = 0
  let unexpected = 0
  await mf.setOptions({
    ...options,
    bindings: {
      ...options.bindings,
      AUTH_MODE: 'github',
      OWNER_GITHUB_ID: '42',
      ALLOWED_GITHUB_USERS: 'example-user, another-user',
      DEPLOY_REPO_ID: '999',
      SESSION_SECRET: randomBytes(32).toString('hex'),
      OAUTH_CLIENT_ID: 'fixture',
      OAUTH_CLIENT_SECRET: randomBytes(24).toString('hex'),
      TEST_SECRET: signing,
    },
    outboundService: async (req) => {
      if (req.url === issuer + '/.well-known/jwks')
        return LocalResponse.json({ keys: [{ ...pub, kid: 'ci', alg: 'RS256' }] })
      if (req.url === 'https://github.com/login/oauth/access_token' && req.method === 'POST')
        return LocalResponse.json({ access_token: 'fixture', scope: '' })
      if (
        req.url === 'https://api.github.com/user' &&
        req.headers.get('Authorization') === 'Bearer fixture'
      )
        return LocalResponse.json(account)
      const endpoint =
        'https://api.agora.io/api/speech-to-text/v1/projects/' + options.bindings.AGORA_APP_ID
      if (req.url === endpoint + '/join' && req.method === 'POST') {
        joins++
        sttBody = await req.json()
        return LocalResponse.json({ agent_id: 'stt-test', status: 'RUNNING', pubBotToken: 'fixture-echo' }, {
          headers: { 'X-Request-ID': 'fixture-request' },
        })
      }
      if (req.url === endpoint + '/agents/stt-test/leave' && req.method === 'POST') {
        leaves++
        return new LocalResponse(null, { status: 200 })
      }
      if (req.url === endpoint + '/agents/stt-test' && req.method === 'GET')
        return LocalResponse.json({ agent_id: 'stt-test', status: leaves ? 'STOPPED' : 'RUNNING' })
      unexpected++
      return new LocalResponse(null, { status: 503 })
    },
  })
  const request = (path, headers = {}, body) =>
    mf.dispatchFetch(base + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'manual',
      headers: { Origin: base, 'Content-Type': 'application/json', 'X-TingYi': '1', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    })
  const start = await request('/')
  assert.equal(start.status, 401)
  assert.ok((await start.text()).includes('Sign in with GitHub'))
  assert.equal((await request('/', { 'Cf-Access-Jwt-Assertion': accessJwt })).status, 401)
  assert.equal((await request('/api/config', { 'X-Local-Guard': 'unused' }, {})).status, 401)
  const signIn = async (profile) => {
    account = profile
    const flow = await request('/auth/login')
    assert.equal(flow.status, 302)
    const state = new URL(flow.headers.get('location')).searchParams.get('state')
    const res = await request('/auth/callback?code=fixture&state=' + state, {
      Cookie: flow.headers.get('set-cookie').split(';')[0],
    })
    assert.equal(res.status, 303)
    const raw = res.headers.getSetCookie().find((s) => s.startsWith('__Host-tingyi='))
    return { Cookie: raw.split(';')[0] }
  }
  const session = await signIn({ id: 42 })
  const member = await signIn({ id: 23, login: 'Example-User' })
  const other = await signIn({ id: 24, login: 'another-user' })
  assert.equal((await request('/', member)).status, 200)
  assert.ok((await (await request('/api/config', member, {})).json()).github)
  assert.equal((await request('/', session)).status, 200)
  assert.ok((await (await request('/api/config', session, {})).json()).github)
  assert.equal(
    (await request('/api/config', { ...session, Origin: 'https://other.example' }, {})).status,
    403,
  )
  const health = async (overrides = {}) =>
    'Bearer ' +
    (await new SignJWT({
      repository: 'example/repo',
      repository_id: '999',
      repository_owner_id: '42',
      ref: 'refs/heads/main',
      workflow_ref: 'example/repo/.github/workflows/verify.yml@refs/heads/main',
      environment: 'production',
      event_name: 'push',
      ...overrides,
    })
      .setSubject('repo:example/repo:environment:production')
      .setIssuedAt()
      .setExpirationTime('5m')
      .setAudience(base)
      .setIssuer(issuer)
      .setProtectedHeader({ alg: 'RS256', kid: 'ci' })
      .sign(keys.privateKey))
  const probe = { Authorization: await health() }
  const diagnosticConfig = '/api/config?diagnostics=1'
  assert.equal((await request(diagnosticConfig, {}, {})).status, 401)
  assert.equal((await request(diagnosticConfig, probe, {})).status, 403)
  for (const headers of [session, member]) {
    const ordinary = await (await request('/api/config', headers, {})).json()
    assert.ok(!Object.hasOwn(ordinary, 'appId'))
    const detail = await request(diagnosticConfig, headers, {})
    assert.equal(detail.status, 200)
    assert.match(detail.headers.get('cache-control'), /no-store/)
    const { appId, ...rest } = await detail.json()
    assert.ok(appId === options.bindings.AGORA_APP_ID)
    assert.ok(JSON.stringify(rest) === JSON.stringify(ordinary))
    assert.ok(!JSON.stringify(rest).includes(options.bindings.AGORA_APP_CERTIFICATE))
  }
  await verifyRelease(
    (path, authenticated, method) =>
      request(path, authenticated ? probe : {}, method === 'POST' ? {} : undefined),
    'fixture-version',
    build,
  )
  for (const override of [
    { event_name: 'pull_request' },
    { ref: 'refs/heads/feature' },
    { repository_id: '123' },
    { repository_owner_id: '23' },
    { environment: 'preview' },
    { workflow_ref: 'other' },
  ]) {
    assert.equal((await request('/api/health', { Authorization: await health(override) })).status, 403)
  }
  const id = randomBytes(16).toString('hex')
  const spec = { id, source: 'en-US', target: 'zh-CN' }
  assert.equal((await request('/api/prepare', probe, spec)).status, 403)
  assert.equal((await request('/api/start', probe, { id, epoch: 1 })).status, 403)
  const prepare = async (headers) => {
    const response = await request('/api/prepare', headers, spec)
    assert.equal(response.status, 200)
    return (await response.json()).channel
  }
  const first = await prepare(session)
  assert.equal((await request('/api/status', member, { id })).status, 404)
  const second = await prepare(member)
  assert.equal(await prepare(member), second)
  assert.equal((await request('/api/status', other, { id })).status, 404)
  const third = await prepare(other)
  assert.equal(new Set([first, second, third]).size, 3)
  assert.equal((await request('/api/stop', member, { id, epoch: 1 })).status, 200)
  assert.equal(await prepare(session), first)
  assert.equal(await prepare(other), third)
  assert.equal((await request('/api/stop', other, { id, epoch: 1 })).status, 200)
  const testJwt = await new SignJWT({})
    .setSubject('test')
    .setIssuedAt()
    .setExpirationTime('2m')
    .setIssuer('tingyi-test')
    .setAudience(base)
    .setProtectedHeader({ alg: 'HS256' })
    .sign(new TextEncoder().encode(signing))
  const testHeaders = { Authorization: 'TingYi-Test ' + testJwt }
  assert.equal((await request('/api/status', testHeaders, { id })).status, 404)
  const machineConfig = await (await request(diagnosticConfig, testHeaders, {})).json()
  assert.ok(!Object.hasOwn(machineConfig, 'appId'))
  assert.equal((await request('/api/status', session, { id })).status, 200)
  assert.equal((await request('/api/stop', session, { id, epoch: 1 })).status, 200)
  const stt = { ...spec, engine: 'stt', id: randomBytes(16).toString('hex') }
  const control = (op, body) => request('/api/' + op, member, body)
  assert.equal((await control('prepare', { ...stt, engine: 'unknown' })).status, 400)
  for (const engine of ['v2vt', 'stt']) {
    for (const [source, target] of [
      ['auto', 'de-DE'],
      ['zh-CN-sichuan', 'ja-JP'],
      ['fr-FR', 'wuu-CN'],
    ]) {
      const trial = { engine, source, target, id: randomBytes(16).toString('hex') }
      assert.equal((await control('prepare', trial)).status, 200)
      await control('stop', { id: trial.id, epoch: 1 })
    }
    for (const [source, target] of [
      ['unknown', 'en-US'],
      ['en-US', 'auto'],
      ['zh-CN', 'zh-CN'],
    ])
      assert.equal((await control('prepare', { ...stt, engine, source, target })).status, 422)
  }
  const ticket = await (await control('prepare', stt)).json()
  assert.ok(ticket.engine === 'stt' && ticket.rtc && !Object.hasOwn(ticket, 'rtm'))
  assert.equal((await control('prepare', { ...stt, engine: 'v2vt' })).status, 409)
  const command = { id: stt.id, epoch: 1 }
  const scope = async (headers) =>
    (await (await request('/api/config', headers, {})).json()).vocabularyScope
  const memberScope = await scope(member)
  assert.ok(memberScope && memberScope !== (await scope(session)))
  const keywords = Array.from({ length: 550 }, (_, i) => '测试词组 ' + i)
  const startWithWords = {
    ...command,
    engine: 'stt',
    vocabularyScope: memberScope,
    vocabulary: { keywords },
  }
  assert.equal(
    (await control('start', { ...startWithWords, vocabularyScope: await scope(other) })).status,
    403,
  )
  assert.equal(
    (await control('start', { ...startWithWords, vocabulary: { context: 'private' } })).status,
    400,
  )
  assert.equal((await control('heartbeat', startWithWords)).status, 413)
  assert.equal(
    (await control('start', { ...startWithWords, vocabulary: { keywords: ['词'.repeat(360000)] } }))
      .status,
    413,
  )
  assert.equal(joins, 0)
  assert.equal((await control('start', { ...command, engine: 'v2vt' })).status, 409)
  for (let i = 0; i < 2; i++)
    assert.equal((await (await control('start', startWithWords)).json()).phase, 'running')
  assert.equal(joins, 1)
  assert.deepEqual(sttBody.keywords, keywords)
  const stored = await (await control('status', command)).json()
  assert.equal(stored.joinResponse.http, 200)
  assert.equal(stored.joinResponse.requestId, 'fixture-request')
  assert.equal(JSON.parse(stored.joinResponse.body).pubBotToken, '[REDACTED]')
  assert.ok(!JSON.stringify(stored).includes('fixture-echo'))
  const { startRequest, startUrl, ...metadata } = stored
  assert.ok(!JSON.stringify(metadata).includes('测试词组') && !('vocabulary' in metadata))
  const captured = JSON.parse(startRequest)
  assert.deepEqual(captured.keywords, keywords)
  assert.equal(captured.rtcConfig.channelName, ticket.channel)
  assert.equal(captured.rtcConfig.pubBotToken, '[REDACTED]')
  assert.ok(!startRequest.includes(sttBody.rtcConfig.pubBotToken))
  assert.ok(!startRequest.includes(options.bindings.AGORA_APP_CERTIFICATE))
  assert.equal(startUrl, 'https://api.agora.io/api/speech-to-text/v1/projects/' + options.bindings.AGORA_APP_ID + '/join')
  assert.equal(sttBody.rtcConfig.channelName, ticket.channel)
  assert.equal(sttBody.rtcConfig.pubBotUid, String(ticket.agent))
  assert.deepEqual(sttBody.rtcConfig.subscribeAudioUids, [String(ticket.uid)])
  assert.ok(sttBody.rtcConfig.pubBotToken && sttBody.rtcConfig.enableJsonProtocol)
  assert.ok(sttBody.maxIdleTime > 0)
  assert.deepEqual(sttBody.translateConfig.languages, [{ source: 'en-US', target: ['zh-CN'] }])
  assert.equal((await request('/api/status', session, command)).status, 404)
  const renewed = await (await control('renew', command)).json()
  assert.ok(renewed.engine === 'stt' && renewed.rtc && !renewed.rtm)
  const resumed = await (
    await control('resume', { ...command, claim: randomBytes(16).toString('hex'), engine: 'stt' })
  ).json()
  assert.ok(resumed.engine === 'stt' && resumed.epoch === 2 && resumed.channel === ticket.channel)
  assert.equal((await control('stop', command)).status, 409)
  const stopped = await (await control('stop', { ...command, epoch: 2 })).json()
  assert.equal(stopped.proof, 'Status query: STOPPED')
  assert.equal(leaves, 1)
  assert.equal(joins, 1)
  await checkSdkStartup(base, build.assets, (path) => request(path, session))
  assert.equal(unexpected, 0)
}
