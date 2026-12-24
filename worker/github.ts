import { base64url, createRemoteJWKSet, jwtVerify, SignJWT } from 'jose'
import type { Actor } from './access.ts'

export interface GitHubSettings {
  SITE_HOST?: string
  OAUTH_CLIENT_ID?: string
  OAUTH_CLIENT_SECRET?: string
  OWNER_GITHUB_ID?: string
  ALLOWED_GITHUB_USERS?: string
  SESSION_SECRET?: string
  DEPLOY_REPO_ID?: string
  TEST_SECRET?: string
}
type Identity = { role: Actor; subject: string }
const session = '__Host-tingyi'
const flow = '__Host-tingyi-login'
const lifetime = 12 * 3600
const encoder = new TextEncoder()
const random = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
const numeric = (id?: string) => /^[1-9]\d{0,19}$/.test(id ?? '')
const actions = 'https://token.actions.githubusercontent.com'
const actionsKeys = createRemoteJWKSet(new URL(actions + '/.well-known/jwks'))

// Only match a login from GitHub's authenticated profile or our signed session.
function allowed(login: unknown, list?: string): login is string {
  if (typeof login !== 'string' || !login || typeof list !== 'string') return false
  const name = login.toLowerCase()
  return list.split(',').some((entry) => entry.trim().toLowerCase() === name)
}

function cookie(name: string, value: string, seconds: number) {
  return name + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + seconds
}
function readCookie(req: Request, name: string) {
  return req.headers
    .get('Cookie')
    ?.split(';')
    .map((v) => v.trim())
    .find((v) => v.startsWith(name + '='))
    ?.slice(name.length + 1)
}
function response(status: number, location?: string, cookies: string[] = [], message?: string) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
  })
  if (location) headers.set('Location', location)
  for (const c of cookies) headers.append('Set-Cookie', c)
  if (!message) return new Response(null, { status, headers })
  headers.set('Content-Type', 'text/html; charset=utf-8')
  return new Response(
    `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Sign in · TingYi</title><style>
    body{margin:0;display:grid;place-items:center;min-height:100dvh;font:16px system-ui;color:#152a30;background:#f4f8f7}
    main{padding:28px;text-align:center;max-width:24rem}h1{letter-spacing:-1px;margin:0}
    p{line-height:1.5;color:#54696d;margin:12px 0 24px}
    a{display:inline-block;padding:14px 24px;border-radius:12px;color:white;background:#006e60;text-decoration:none;font-weight:600}
    a:hover{background:#005347}</style><main><h1>TingYi</h1><p>${message}</p>
    <a href="/auth/login">Sign in with GitHub</a></main></html>`,
    { status, headers },
  )
}

// Bind the short-lived Actions identity to this exact repository and its protected release job.
async function machine(raw: string, env: GitHubSettings, audience: string): Promise<Identity | undefined> {
  const testKey = env.TEST_SECRET
  if (
    raw.startsWith('TingYi-Test ') &&
    testKey &&
    testKey.length >= 32 &&
    testKey !== env.SESSION_SECRET &&
    testKey !== env.OAUTH_CLIENT_SECRET
  ) {
    const { payload } = await jwtVerify(raw.slice('TingYi-Test '.length), encoder.encode(testKey), {
      issuer: 'tingyi-test',
      audience,
      subject: 'test',
      algorithms: ['HS256'],
      requiredClaims: ['iat', 'exp'],
      maxTokenAge: '5m',
    })
    return { role: 'test', subject: 'test:' + payload.sub }
  }
  if (!raw.startsWith('Bearer ') || !numeric(env.DEPLOY_REPO_ID)) return
  const { payload: p } = await jwtVerify(raw.slice(7), actionsKeys, {
    issuer: actions,
    audience,
    algorithms: ['RS256'],
    requiredClaims: ['iat', 'exp', 'sub'],
    maxTokenAge: '10m',
  })
  if (
    p.repository_id !== env.DEPLOY_REPO_ID ||
    p.repository_owner_id !== env.OWNER_GITHUB_ID ||
    p.environment !== 'production' ||
    p.event_name !== 'push' ||
    p.ref !== 'refs/heads/main' ||
    typeof p.repository !== 'string' ||
    p.workflow_ref !== p.repository + '/.github/workflows/verify.yml@refs/heads/main'
  )
    return
  return { role: 'health', subject: 'health:' + env.DEPLOY_REPO_ID }
}

export async function githubAccess(req: Request, env: GitHubSettings): Promise<Response | Identity> {
  const { origin, host, protocol, pathname, searchParams } = new URL(req.url)
  if (protocol !== 'https:' || !env.SITE_HOST || host !== env.SITE_HOST) return response(403)
  const {
    OAUTH_CLIENT_ID: client,
    OAUTH_CLIENT_SECRET: secret,
    SESSION_SECRET: signing,
    OWNER_GITHUB_ID: owner,
  } = env
  if (
    !client ||
    !secret ||
    !owner ||
    !numeric(owner) ||
    !signing ||
    signing.length < 32 ||
    signing === secret
  )
    return response(503)
  const key = encoder.encode(signing)
  const callback = origin + '/auth/callback'
  const issue = (kind: 'login' | 'session', sub: string, ttl: number, data: Record<string, string>) =>
    new SignJWT(data)
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime(ttl + 's')
      .setSubject(sub)
      .setIssuer(origin)
      .setAudience(kind + ':' + client)
      .sign(key)
  const verify = (kind: 'login' | 'session', value: string) =>
    jwtVerify(value, key, {
      subject: kind === 'login' ? 'pending' : undefined,
      issuer: origin,
      audience: kind + ':' + client,
      algorithms: ['HS256'],
      requiredClaims: ['exp', 'iat', 'sub'],
      maxTokenAge: kind === 'login' ? 600 : lifetime,
    })
  const clearFlow = cookie(flow, '', 0)
  const clearSession = cookie(session, '', 0)
  const forbidden = () =>
    response(
      403,
      undefined,
      [clearFlow, clearSession],
      req.method === 'GET' && (pathname === '/' || pathname === '/auth/callback')
        ? 'This GitHub account is not authorized. Contact the site owner or use another account.'
        : undefined,
    )
  if (pathname === '/auth/logout') {
    if (req.method !== 'POST' || req.headers.get('Origin') !== origin || req.headers.get('X-TingYi') !== '1')
      return response(403)
    return response(204, undefined, [clearSession, clearFlow])
  }
  if (pathname === '/auth/login' && req.method === 'GET') {
    const state = random(),
      verifier = random()
    const challenge = base64url.encode(
      new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))),
    )
    const query = new URLSearchParams({
      client_id: client,
      redirect_uri: callback,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    })
    const pending = await issue('login', 'pending', 600, { state, verifier })
    return response(302, 'https://github.com/login/oauth/authorize?' + query, [cookie(flow, pending, 600)])
  }
  if (pathname === '/auth/callback' && req.method === 'GET') {
    const deny = () => response(403, undefined, [clearFlow], 'Sign-in failed. Try again.')
    const code = searchParams.get('code'),
      pending = readCookie(req, flow)
    if (
      !code ||
      !pending ||
      searchParams.has('error') ||
      searchParams.getAll('state').length !== 1 ||
      searchParams.getAll('code').length !== 1
    )
      return deny()
    try {
      const { payload } = await verify('login', pending)
      if (payload.state !== searchParams.get('state') || typeof payload.verifier !== 'string') return deny()
      // Workers supports manual redirects. Reject every non-2xx before reading the body.
      const token = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
        headers: { Accept: 'application/json' },
        body: new URLSearchParams({
          client_id: client,
          client_secret: secret,
          code,
          redirect_uri: callback,
          code_verifier: payload.verifier,
        }),
      })
      if (!token.ok) return deny()
      const grant = (await token.json()) as { access_token?: string; scope?: string }
      if (typeof grant.access_token !== 'string' || !grant.access_token || grant.scope) return deny()
      const profile = await fetch('https://api.github.com/user', {
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
        headers: {
          Authorization: 'Bearer ' + grant.access_token,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'TingYi',
        },
      })
      if (!profile.ok) return deny()
      const account = (await profile.json()) as { id?: number; login?: unknown }
      const id = String(account.id)
      if (!Number.isSafeInteger(account.id) || !numeric(id)) return deny()
      const claims: Record<string, string> = { jti: random() }
      if (id !== owner) {
        if (!allowed(account.login, env.ALLOWED_GITHUB_USERS)) return forbidden()
        claims.login = account.login.toLowerCase()
      }
      const signed = await issue('session', id, lifetime, claims)
      return response(303, '/', [clearFlow, cookie(session, signed, lifetime)])
    } catch {
      return deny()
    }
  }
  const auth = req.headers.get('Authorization')
  try {
    if (auth) return (await machine(auth, env, origin)) ?? response(403)
    const value = readCookie(req, session)
    if (value) {
      const { payload } = await verify('session', value)
      if (payload.sub === owner) return { role: 'owner', subject: 'github:' + owner }
      if (typeof payload.sub === 'string' && numeric(payload.sub) && payload.login !== undefined) {
        if (!allowed(payload.login, env.ALLOWED_GITHUB_USERS)) return forbidden()
        return { role: 'member', subject: 'github:' + payload.sub }
      }
    }
  } catch {
    if (auth) return response(403)
  }
  if (pathname === '/' && req.method === 'GET')
    return response(401, undefined, [clearSession], 'Sign in to start live translation.')
  return response(401)
}
