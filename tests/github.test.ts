import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import { SignJWT } from 'jose'
import { githubAccess } from '../worker/github.ts'

const host = 'tingyi.example.workers.dev'
const base = 'https://' + host
const settings = () => ({
  SITE_HOST: host,
  OWNER_GITHUB_ID: '42',
  OAUTH_CLIENT_ID: 'fixture',
  OAUTH_CLIENT_SECRET: randomBytes(24).toString('hex'),
  SESSION_SECRET: randomBytes(32).toString('hex'),
})
function web(result: Awaited<ReturnType<typeof githubAccess>>) {
  assert.ok(result instanceof Response)
  return result
}
async function begin(env: ReturnType<typeof settings>) {
  const redirect = web(await githubAccess(new Request(base + '/auth/login'), env))
  assert.equal(redirect.status, 302)
  const address = new URL(redirect.headers.get('location')!)
  assert.equal(address.origin + address.pathname, 'https://github.com/login/oauth/authorize')
  assert.equal(address.searchParams.get('redirect_uri'), base + '/auth/callback')
  assert.equal(address.searchParams.has('scope'), false)
  assert.equal(address.searchParams.get('code_challenge_method'), 'S256')
  const state = address.searchParams.get('state')!
  assert.ok(state.length >= 32)
  const cookie = redirect.headers.get('set-cookie')!
  assert.ok(cookie.includes('HttpOnly') && cookie.includes('Secure') && cookie.includes('SameSite=Lax'))
  assert.ok(!cookie.includes(env.OAUTH_CLIENT_SECRET) && !address.href.includes(env.OAUTH_CLIENT_SECRET))
  return {
    state,
    challenge: address.searchParams.get('code_challenge'),
    cookie: cookie.split(';')[0],
    path: base + '/auth/callback?code=fixture&state=' + state,
  }
}

test('GitHub callback requires a matching browser flow and fixed host before contacting GitHub', async (t) => {
  const env = settings()
  const first = await begin(env)
  const other = await begin(env)
  assert.notEqual(first.state, other.state)
  const network = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  for (const [path, cookie] of [
    [first.path, ''],
    [first.path, other.cookie],
    [first.path, first.cookie + 'x'],
    [first.path + '&state=other', first.cookie],
    [first.path + '&code=other', first.cookie],
    [first.path.replace(host, 'preview.example.org'), first.cookie],
    [first.path.replace('https:', 'http:'), first.cookie],
    [first.path + '&error=denied', first.cookie],
  ]) {
    const res = web(await githubAccess(new Request(path, { headers: { cookie } }), env))
    assert.equal(res.status, 403)
    assert.ok(!res.headers.has('location'))
  }
  assert.equal(network.mock.callCount(), 0)
  assert.equal(web(await githubAccess(new Request(base), { ...env, SESSION_SECRET: '' })).status, 503)
})

test('GitHub verifies the numeric owner, discards the provider grant and binds the session', async (t) => {
  const env = settings()
  const flow = await begin(env)
  const marker = randomBytes(24).toString('hex')
  let user = 41
  let scope = ''
  let proof = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === 'https://github.com/login/oauth/access_token') {
      const body = init.body as URLSearchParams
      proof =
        init.method === 'POST' &&
        init.redirect === 'manual' &&
        body.get('client_secret') === env.OAUTH_CLIENT_SECRET &&
        body.get('redirect_uri') === base + '/auth/callback' &&
        createHash('sha256').update(body.get('code_verifier')!).digest('base64url') === flow.challenge
      return Response.json({ access_token: marker, scope })
    }
    if (
      url !== 'https://api.github.com/user' ||
      init.redirect !== 'manual' ||
      new Headers(init.headers).get('Authorization') !== 'Bearer ' + marker
    )
      throw Error('Unexpected request')
    return Response.json({ login: 'same-name', id: user })
  })
  const callback = () => githubAccess(new Request(flow.path, { headers: { cookie: flow.cookie } }), env)
  assert.equal(web(await callback()).status, 403)
  user = 42
  scope = 'repo'
  assert.equal(web(await callback()).status, 403)
  scope = ''
  const res = web(await callback())
  assert.equal(res.status, 303)
  assert.ok(proof)
  assert.equal(res.headers.get('location'), '/')
  assert.match(res.headers.get('cache-control')!, /no-store/)
  const cookies = res.headers.getSetCookie()
  assert.ok(cookies.every((c) => !c.includes(marker) && !c.includes(env.OAUTH_CLIENT_SECRET)))
  assert.ok(cookies.some((c) => c.startsWith('__Host-tingyi-login=;') && c.includes('Max-Age=0')))
  const session = cookies.find((c) => c.startsWith('__Host-tingyi='))!
  assert.ok(
    ['HttpOnly', 'Secure', 'Path=/', 'SameSite=Lax', 'Max-Age=43200'].every((flag) => session.includes(flag)),
  )
  const cookie = session.split(';')[0]
  const owner = new Request(base, { headers: { cookie } })
  assert.deepEqual(await githubAccess(owner, env), { role: 'owner', subject: 'github:42' })
  assert.equal(web(await githubAccess(owner, { ...env, OWNER_GITHUB_ID: '99' })).status, 401)
  const expired = await new SignJWT({})
    .setSubject('42')
    .setIssuedAt(10)
    .setExpirationTime(11)
    .setIssuer(base)
    .setAudience('session:fixture')
    .setProtectedHeader({ alg: 'HS256' })
    .sign(new TextEncoder().encode(env.SESSION_SECRET))
  for (const value of [
    cookie + 'x',
    '__Host-tingyi=' + expired,
    flow.cookie.replace('tingyi-login', 'tingyi'),
  ]) {
    assert.equal(web(await githubAccess(new Request(base, { headers: { cookie: value } }), env)).status, 401)
  }
  const logout = (origin: string) =>
    githubAccess(
      new Request(base + '/auth/logout', {
        method: 'POST',
        headers: { cookie, origin, 'X-TingYi': '1' },
      }),
      env,
    )
  assert.equal(web(await logout('https://other.example')).status, 403)
  const noHeader = new Request(base + '/auth/logout', { method: 'POST', headers: { origin: base, cookie } })
  assert.equal(web(await githubAccess(noHeader, env)).status, 403)
  const out = web(await logout(base))
  assert.equal(out.status, 204)
  assert.ok(
    out.headers.getSetCookie().some((c) => c.startsWith('__Host-tingyi=;') && c.includes('Max-Age=0')),
  )
})

test('membership uses the exact GitHub login, keeps the numeric subject and rechecks the list', async (t) => {
  const env = { ...settings(), ALLOWED_GITHUB_USERS: '' }
  let account: { id: number; login?: string } = {
    id: 23,
    login: 'Example-User',
  }
  const network = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === 'https://github.com/login/oauth/access_token')
      return Response.json({ access_token: 'fixture', scope: '' })
    if (url === 'https://api.github.com/user') return Response.json(account)
    throw Error('Unexpected request')
  })
  const signIn = async () => {
    const flow = await begin(env)
    return web(await githubAccess(new Request(flow.path, { headers: { cookie: flow.cookie } }), env))
  }
  for (const list of ['', ' , , ', 'example,example-user2,*,@example-user,23']) {
    env.ALLOWED_GITHUB_USERS = list
    const denied = await signIn()
    assert.equal(denied.status, 403)
    assert.match(await denied.text(), /not authorized/)
  }
  env.ALLOWED_GITHUB_USERS = ' other, EXAMPLE-user , ,example-user '
  const accepted = await signIn()
  assert.equal(accepted.status, 303)
  const cookie = accepted.headers
    .getSetCookie()
    .find((c) => c.startsWith('__Host-tingyi='))!
    .split(';')[0]
  const get = (path: string) => githubAccess(new Request(base + path, { headers: { cookie } }), env)
  const count = network.mock.callCount()
  assert.deepEqual(await get('/'), { role: 'member', subject: 'github:23' })
  env.ALLOWED_GITHUB_USERS = 'other'
  for (const path of ['/', '/assets/site.js', '/api/config', '/api/health']) {
    const removed = web(await get(path))
    assert.equal(removed.status, 403)
    assert.ok(
      removed.headers.getSetCookie().some((c) => c.startsWith('__Host-tingyi=;') && c.includes('Max-Age=0')),
    )
  }
  assert.equal(network.mock.callCount(), count)
  for (account of [
    { id: 23 },
    { id: 23, login: 'renamed' },
    { id: 0, login: 'other' },
    { id: 1.5, login: 'other' },
  ]) {
    assert.equal((await signIn()).status, 403)
  }
})
