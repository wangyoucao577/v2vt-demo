import { test } from 'node:test'
import assert from 'node:assert/strict'
import { authorizeClaims } from '../worker/access.ts'
import { profile } from '../worker/profile.ts'
import { nextDeadline } from '../worker/lifecycle.ts'
import { defaultPairs, isPair, supportedPairs } from '../src/contract.ts'

const settings = { ACCESS_EMAIL: 'owner@example.org', HEALTH_CLIENT_ID: 'health', TEST_CLIENT_ID: 'test' }
const base = { exp: 2e9, type: 'app', sub: 'user', email: 'owner@example.org' }
test('Access identity allowlists are independent and fail closed', () => {
  assert.equal(authorizeClaims(base, settings), 'owner')
  assert.equal(authorizeClaims({ ...base, type: 'org' }, settings), undefined)
  assert.equal(authorizeClaims({ ...base, common_name: 'health', sub: '' }, settings), 'health')
  assert.equal(authorizeClaims({ ...base, common_name: 'test' }, settings), 'test')
  assert.equal(authorizeClaims({ ...base, common_name: 'other' }, settings), undefined)
  assert.equal(authorizeClaims({ ...base, email: 'other@example.org' }, settings), undefined)
  assert.equal(authorizeClaims({ ...base, exp: undefined }, settings), undefined)
})
test('production heartbeat is independent of test deadlines', () => {
  const now = 3600_000
  const r = {
    id: 'x',
    uid: 1,
    source: 'en-US',
    name: 'local',
    agent: 2,
    channel: 'one',
    phase: 'running' as const,
    created: 0,
    submitted: 100,
    heartbeat: now,
  }
  assert.equal(nextDeadline({ ...r, test: false }), now + 60000)
  assert.ok(nextDeadline({ ...r, test: true }) < now)
  assert.equal(nextDeadline({ ...r, test: true, testWindow: 'english-10' }), 625100)
  assert.equal(nextDeadline({ ...r, test: true, testWindow: 'continuous-60' }), 3625100)
})
test('explicit language lists retain auto as a source only', () => {
  assert.deepEqual(supportedPairs(defaultPairs), defaultPairs)
  assert.deepEqual(
    supportedPairs([
      ['auto', 'zh-CN'],
      ['zh-CN', 'auto'],
      ['AUTO', 'en-US'],
    ]),
    [['auto', 'zh-CN']],
  )
})
test('server rejects unsafe profile, invalid combinations and same language', () => {
  const value = { path: '/api/sample/v1/projects', properties: {} }
  assert.ok(profile(JSON.stringify(value)))
  assert.equal(profile(JSON.stringify({ ...value, path: 'https://example.org/' })), undefined)
  assert.equal(profile(JSON.stringify({ ...value, idleSeconds: 0 })), undefined)
  assert.equal(profile(JSON.stringify({ ...value, properties: { token: 'not-accepted' } })), undefined)
  const pairs = supportedPairs([
    ['ja-JP', 'zh-CN'],
    ['en-US', 'auto'],
    ['en-US', 'en-US'],
  ])
  assert.equal(pairs.length, 1)
  assert.ok(isPair(pairs, 'ja-JP', 'zh-CN'))
  assert.ok(!isPair(pairs, 'ja-JP', 'en-US'))
})

import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { identify } from '../worker/access.ts'
test('Access checks issuer, audience, signature, expiry, hostname and role', async (t) => {
  const issuer = 'https://test.cloudflareaccess.com'
  const host = 'tingyi.test.workers.dev'
  const env = { ...settings, ACCESS_AUD: 'tingyi', ACCESS_ISSUER: issuer, SITE_HOST: host }
  const keys = await generateKeyPair('RS256')
  const other = await generateKeyPair('RS256')
  const publicKey = await exportJWK(keys.publicKey)
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(String(url), issuer + '/cdn-cgi/access/certs')
    return Response.json({ keys: [{ ...publicKey, kid: 'one', alg: 'RS256' }] })
  })
  const signed = async (
    overrides: Record<string, unknown> = {},
    key = keys.privateKey,
    hostname = host,
  ) => {
    const jwt = await new SignJWT({
      ...base,
      iss: issuer,
      aud: ['tingyi'],
      exp: Math.floor(Date.now() / 1000) + 60,
      ...overrides,
    })
      .setIssuedAt()
      .setProtectedHeader({ alg: 'RS256', kid: 'one' })
      .sign(key)
    return identify(
      new Request('https://' + hostname + '/', { headers: { 'Cf-Access-Jwt-Assertion': jwt } }),
      env,
    )
  }
  assert.equal((await signed())?.role, 'owner')
  assert.equal((await signed({ common_name: 'health', sub: '' }))?.role, 'health')
  assert.equal(await signed({ exp: 1 }), undefined)
  assert.equal(await signed({ aud: 'wrong' }), undefined)
  assert.equal(await signed({ iss: 'https://other.example' }), undefined)
  assert.equal(await signed({}, other.privateKey), undefined)
  assert.equal(await signed({}, keys.privateKey, 'wrong.example'), undefined)
  assert.equal(await signed({ nbf: Math.floor(Date.now() / 1000) + 600 }), undefined)
})
