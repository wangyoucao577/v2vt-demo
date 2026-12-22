import { test } from 'node:test'
import assert from 'node:assert/strict'
import { prepareWorker } from '../tools/prepare-worker.ts'

const env = {
  WORKER_PREPARATION: 'create',
  GITHUB_ACTIONS: 'true',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_REPOSITORY_OWNER: 'owner',
  GITHUB_ACTOR: 'owner',
  GITHUB_TRIGGERING_ACTOR: 'owner',
  CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
  CLOUDFLARE_API_TOKEN: 'fixture',
  SITE_HOST: 'tingyi.example.workers.dev',
}
const base = 'https://api.cloudflare.com/client/v4/accounts/' + env.CLOUDFLARE_ACCOUNT_ID + '/workers'
const worker = {
  id: 'b'.repeat(32),
  name: 'tingyi',
  subdomain: { enabled: false, previews_enabled: false },
}
const path = '/workers/' + worker.id
const ok = (result: unknown) => Response.json({ success: true, errors: [], result })
const failure = (status: number, ...codes: number[]) =>
  Response.json({ success: false, result: null, errors: codes.map((code) => ({ code })) }, { status })

function fixture(overrides: Record<string, Response> = {}) {
  const replies: Record<string, Response> = {
    'GET /subdomain': ok({ subdomain: 'example' }),
    'GET /workers/tingyi': failure(404, 10007),
    'POST /workers': ok(worker),
    ['GET ' + path]: ok(worker),
    ['GET ' + path + '/versions']: ok([]),
    ...overrides,
  }
  const calls: string[] = []
  const writes: unknown[] = []
  const run = (changes = {}) =>
    prepareWorker({ ...env, ...changes }, async (url, init) => {
      const key = init.method + ' ' + url.slice(base.length)
      calls.push(key)
      assert.ok(url.startsWith(base + '/'))
      assert.equal(init.redirect, 'error')
      assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer fixture')
      if (init.body) writes.push(JSON.parse(String(init.body)))
      assert.ok(replies[key], 'Unexpected operation')
      return replies[key]
    })
  return { run, calls, writes }
}

test('creates only empty metadata, then verifies the saved Worker by ID and checks for versions', async () => {
  const api = fixture()
  await api.run()
  assert.deepEqual(api.calls, [
    'GET /subdomain',
    'GET /workers/tingyi',
    'POST /workers',
    'GET ' + path,
    'GET ' + path + '/versions',
  ])
  assert.deepEqual(api.writes, [
    {
      name: 'tingyi',
      subdomain: { enabled: false, previews_enabled: false },
      observability: { enabled: false },
      logpush: false,
      tags: [],
      tail_consumers: [],
    },
  ])
})

test('rejects ordinary CI, non-owner dispatches, reruns and missing configuration before any call', async () => {
  for (const changes of [
    { WORKER_PREPARATION: '' },
    { WORKER_PREPARATION: 'deploy' },
    { GITHUB_ACTIONS: '' },
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_REF: 'refs/heads/feature' },
    { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_ACTOR: 'another' },
    { GITHUB_TRIGGERING_ACTOR: 'another' },
    { CLOUDFLARE_ACCOUNT_ID: '../' },
    { CLOUDFLARE_API_TOKEN: '' },
    { SITE_HOST: '' },
  ]) {
    const api = fixture()
    await assert.rejects(api.run(changes))
    assert.deepEqual(api.calls, [])
  }
})

const version = { id: 'initial', number: 1 }
const historyPath = 'GET /scripts/tingyi/deployments'
const uploadPath = 'POST ' + path + '/versions?deploy=true'
const history = { deployments: [{ versions: [{ version_id: version.id, percentage: 100 }] }] }

function initialization(before: Record<string, Response> = {}, after: Record<string, Response> = {}) {
  const read = 'GET ' + path
  const list = read + '/versions'
  const start: Record<string, Response> = {
    'GET /subdomain': ok({ subdomain: 'example' }),
    'GET /workers/tingyi': ok(worker),
    [read]: ok(worker),
    [list]: ok([]),
    [uploadPath]: ok(version),
    ...before,
  }
  const finish: Record<string, Response> = {
    [read]: ok(worker),
    [list]: ok([version]),
    [historyPath]: ok(history),
    ...after,
  }
  const writes: string[] = []
  const run = () =>
    prepareWorker({ ...env, WORKER_PREPARATION: 'initialize' }, async (url, init) => {
      const key = init.method + ' ' + url.slice(base.length)
      const replies = writes.length ? finish : start
      if (init.method !== 'GET') writes.push(String(init.body))
      assert.ok(url.startsWith(base + '/'))
      assert.equal(init.redirect, 'error')
      assert.ok(replies[key], 'Unexpected operation')
      return replies[key]
    })
  return { run, writes }
}

test('the first private version contains only an unconditional 403 handler and no bindings', async () => {
  const api = initialization()
  await api.run()
  assert.equal(api.writes.length, 1)
  const payload = JSON.parse(api.writes[0])
  assert.deepEqual(Object.keys(payload).sort(), ['bindings', 'compatibility_date', 'main_module', 'modules'])
  assert.deepEqual(payload.bindings, [])
  assert.equal(payload.modules.length, 1)
  const [module] = payload.modules
  assert.equal(module.name, payload.main_module)
  assert.equal(module.content_type, 'application/javascript+module')
  const handler = (await import('data:text/javascript;base64,' + module.content_base64)).default
  for (const method of ['GET', 'POST', 'OPTIONS']) {
    const response = await handler.fetch(new Request('https://example.org/api/start', { method }))
    assert.equal(response.status, 403)
    assert.equal(await response.text(), '')
  }
})

test('initialization never creates a missing Worker or writes to a public or nonempty one', async () => {
  for (const [key, response] of [
    ['GET /workers/tingyi', failure(404, 10007)],
    ['GET /workers/tingyi', ok({ ...worker, subdomain: { enabled: true, previews_enabled: false } })],
    ['GET ' + path, ok({ ...worker, subdomain: { enabled: false, previews_enabled: true } })],
    ['GET ' + path, ok({ ...worker, references: { domains: [{}] } })],
    ['GET ' + path, ok({ ...worker, id: 'c'.repeat(32) })],
    ['GET ' + path + '/versions', ok([version])],
    ['GET ' + path + '/versions', failure(403, 10007)],
  ] as const) {
    const api = initialization({ [key]: response })
    await assert.rejects(api.run())
    assert.deepEqual(api.writes, [])
  }
})

test('an unverified activation fails without attempting a second write', async () => {
  for (const api of [
    initialization({ [uploadPath]: failure(409, 10040) }),
    initialization({ [uploadPath]: ok({ ...version, number: 2 }) }),
    initialization({}, { ['GET ' + path]: ok({ ...worker, subdomain: {} }) }),
    initialization({}, { ['GET ' + path + '/versions']: ok([version, version]) }),
    initialization({}, { [historyPath]: ok({ deployments: [] }) }),
    initialization(
      {},
      { [historyPath]: ok({ deployments: [{ versions: [{ version_id: 'other', percentage: 100 }] }] }) },
    ),
  ]) {
    await assert.rejects(api.run())
    assert.equal(api.writes.length, 1)
  }
})

test('a wrong account, an existing Worker or an ambiguous lookup never permits creation', async () => {
  const wrong = fixture()
  await assert.rejects(wrong.run({ SITE_HOST: 'tingyi.other.workers.dev' }))
  assert.deepEqual(wrong.calls, ['GET /subdomain'])
  for (const lookup of [
    ok(worker),
    ok(null),
    failure(403, 10007),
    failure(404, 10002),
    failure(404, 10007, 10002),
    new Response('not found', { status: 404 }),
  ]) {
    const api = fixture({ 'GET /workers/tingyi': lookup })
    await assert.rejects(api.run())
    assert.deepEqual(api.calls, ['GET /subdomain', 'GET /workers/tingyi'])
  }
})

test('a race or incomplete post-creation checks fail without retrying or changing existing resources', async () => {
  for (const [key, response] of [
    ['POST /workers', failure(409, 10040)],
    ['POST /workers', ok({ ...worker, id: '../' })],
    ['GET ' + path, failure(503, 10002)],
    ['GET ' + path, ok({ ...worker, name: 'other' })],
    ['GET ' + path, ok({ ...worker, subdomain: {} })],
    ['GET ' + path, ok({ ...worker, subdomain: { enabled: true, previews_enabled: false } })],
    ['GET ' + path, ok({ ...worker, subdomain: { enabled: false, previews_enabled: true } })],
    ['GET ' + path, ok({ ...worker, references: { domains: [{}] } })],
    ['GET ' + path + '/versions', ok([{}])],
    ['GET ' + path + '/versions', ok({})],
  ] as const) {
    const api = fixture({ [key]: response })
    await assert.rejects(api.run())
    assert.equal(api.writes.length, 1)
    assert.equal(api.calls.at(-1), key)
  }
})
