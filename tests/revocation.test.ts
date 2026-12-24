import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { SignJWT } from 'jose'
import worker, { Session } from '../worker/index.ts'
import { LEASE_MS, type Run } from '../worker/lifecycle.ts'

test('revoked members cannot extend a running lease and the alarm confirms cleanup', async (t) => {
  const key = () => randomBytes(16).toString('hex')
  const host = 'tingyi.example.workers.dev'
  const origin = 'https://' + host
  const id = key()
  let task: Run | undefined
  let deadline = 0
  const state = {
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => fn(),
    storage: {
      get: async () => structuredClone(task),
      put: async (_key: string, value: Run) => {
        task = structuredClone(value)
      },
      setAlarm: async (when: number) => {
        deadline = when
      },
    },
  } as unknown as DurableObjectState
  const env = {
    SITE_HOST: host,
    AUTH_MODE: 'github',
    OWNER_GITHUB_ID: '42',
    ALLOWED_GITHUB_USERS: 'example-user',
    SESSION_SECRET: key(),
    OAUTH_CLIENT_ID: 'fixture',
    OAUTH_CLIENT_SECRET: key(),
    AGORA_APP_ID: key(),
    AGORA_APP_CERTIFICATE: key(),
    ENABLE_AGENT: 'yes',
    SERVICE_PROFILE: JSON.stringify({
      path: '/api/example/v1/projects',
      properties: {},
    }),
    RUNS: {
      idFromName: (name: string) => name,
      get: (name: string) => {
        assert.equal(name, 'github:23:' + id)
        return {
          fetch: (url: string, init: RequestInit) => session.fetch(new Request(url, init)),
        }
      },
    } as unknown as DurableObjectNamespace,
  }
  const session = new Session(state, env)
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const action = new URL(url).pathname.split('/').pop()!
    calls.push(action)
    if (action === 'join') return Response.json({ agent_id: 'fixture-agent', status: 'RUNNING' })
    if (action === 'leave') return Response.json({})
    if (action === 'fixture-agent') return Response.json({ agent_id: 'fixture-agent', status: 'STOPPED' })
    throw Error('Unexpected call')
  })
  const jwt = await new SignJWT({ login: 'example-user' })
    .setSubject('23')
    .setIssuedAt()
    .setExpirationTime('12h')
    .setIssuer(origin)
    .setAudience('session:fixture')
    .setProtectedHeader({ alg: 'HS256' })
    .sign(new TextEncoder().encode(env.SESSION_SECRET))
  const call = (op: string) =>
    worker.fetch(
      new Request(origin + '/api/' + op, {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          'X-TingYi': '1',
          Cookie: '__Host-tingyi=' + jwt,
        },
        body: JSON.stringify({
          id,
          epoch: 1,
          source: 'en-US',
          target: 'zh-CN',
        }),
      }),
      env,
    )
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  assert.equal((await call('prepare')).status, 200)
  assert.equal((await call('start')).status, 200)
  assert.equal(task?.phase, 'running')
  now += 10000
  assert.equal((await call('heartbeat')).status, 200)
  assert.equal(deadline, now + LEASE_MS)
  env.ALLOWED_GITHUB_USERS = ''
  now += 10000
  for (const op of ['config', 'prepare', 'start', 'heartbeat', 'status', 'renew', 'resume', 'stop'])
    assert.equal((await call(op)).status, 403)
  assert.equal(deadline, now - 10000 + LEASE_MS)
  now = deadline
  await session.alarm()
  assert.deepEqual(calls, ['join', 'leave', 'fixture-agent'])
  assert.equal(task?.phase, 'stopped')
  assert.equal(task?.confirmed, now)
})
