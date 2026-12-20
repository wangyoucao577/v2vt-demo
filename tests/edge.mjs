import { Miniflare, Response as LocalResponse } from 'miniflare'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readBuild, verifyRelease } from '../tools/release-checks.ts'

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
  const mf = new Miniflare({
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
        const path = new URL(request.url).pathname
        if (path === '/') return new LocalResponse(build.html, { headers: { 'content-type': 'text/html' } })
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
  })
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
  } finally {
    await mf.dispose()
  }
})
