import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { isStartTimeout, startFailure, startupStats } from '../src/startup.ts'
import { Session } from '../worker/index.ts'
import { recoveryDelay, terminal, type Run } from '../worker/lifecycle.ts'

// Run the real Worker lifecycle against an in-memory store and a stubbed provider.
function fixture(engine: 'v2vt' | 'stt') {
  const key = () => randomBytes(16).toString('hex')
  const id = key()
  let task: Run
  let alarm = 0
  const state = {
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => fn(),
    storage: {
      get: async () => structuredClone(task),
      put: async (_key: string, value: Run) => {
        task = structuredClone(value)
      },
      setAlarm: async (when: number) => {
        alarm = when
      },
    },
  } as unknown as DurableObjectState
  const session = new Session(state, {
    AGORA_APP_ID: key(),
    AGORA_APP_CERTIFICATE: key(),
    ENABLE_AGENT: 'yes',
    SERVICE_PROFILE: JSON.stringify({ path: '/api/example/v1/projects', properties: {} }),
    RUNS: {} as DurableObjectNamespace,
  })
  const call = async (op: string) => {
    const response = await session.fetch(
      new Request('https://task.invalid/api/' + op, {
        method: 'POST',
        body: JSON.stringify({ id, engine, source: 'auto', target: 'zh-CN', epoch: 1, test: false }),
      }),
    )
    assert.equal(response.status, 200)
    return (await response.json()) as Run
  }
  return { call, alarm: () => session.alarm(), read: () => task, deadline: () => alarm }
}

for (const engine of ['stt', 'v2vt'] as const) {
  test(engine + ' explicit refusal is terminal, idempotent and retains only a safe start code', async (t) => {
    const f = fixture(engine)
    const calls: string[] = []
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      calls.push(new URL(url).pathname.split('/').pop()!)
      return Response.json(
        { code: 'INVALID_ARGUMENT', message: 'private input', reason: 'PrivateWord' },
        { status: 400 },
      )
    })
    await f.call('prepare')
    const run = await f.call('start')
    assert.equal(run.phase, 'rejected')
    assert.equal(run.proof, 'Explicit rejection')
    assert.equal(run.startHttp, 400)
    assert.equal(run.startError, 'INVALID_ARGUMENT')
    const snapshot = run.startRequest!
    assert.ok(snapshot)
    assert.ok(snapshot.includes(run.channel))
    assert.equal(JSON.parse(snapshot).name, run.name)
    assert.ok(run.startUrl?.endsWith('/join'))
    assert.match(startFailure(run, false), /HTTP 400.*specific source language/)
    assert.doesNotMatch(JSON.stringify(run), /private/i)
    assert.equal((await f.call('start')).phase, 'rejected')
    const stop = await f.call('stop')
    assert.equal(stop.leaveHttp, undefined)
    assert.equal(stop.startRequest, snapshot)
    assert.equal(stop.startUrl, run.startUrl)
    assert.deepEqual(calls, ['join'])
  })
  for (const bodyTimeout of [false, true]) {
    test(
      engine +
        ' automatically leaves the matched task after a ' +
        (bodyTimeout ? 'response-body' : 'Join') +
        ' timeout',
      async (t) => {
        const f = fixture(engine)
        let now = Date.now()
        t.mock.method(Date, 'now', () => now)
        const limits: number[] = []
        const signals = new Map<AbortSignal, AbortController>()
        t.mock.method(AbortSignal, 'timeout', (ms: number) => {
          limits.push(ms)
          const controller = new AbortController()
          signals.set(controller.signal, controller)
          return controller.signal
        })
        const calls: string[] = []
        t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
          const u = new URL(url)
          const op = u.pathname.split('/').pop()!
          calls.push(op)
          if (op === 'join') {
            if (!bodyTimeout) throw new DOMException('Fixture', 'TimeoutError')
            const response = Response.json({})
            t.mock.method(response, 'json', async () => {
              signals.get(init.signal!)!.abort(new DOMException('Fixture', 'TimeoutError'))
              throw new DOMException('Fixture', 'AbortError')
            })
            return response
          }
          const row = f.read()
          const agent = { agent_id: 'fixture-agent', name: row.name, channel: row.channel }
          if (op === 'agents') {
            const matches = engine === 'v2vt' || u.searchParams.get('state') === '2'
            return Response.json({ data: { list: matches ? [{ ...agent, status: 'RUNNING' }] : [] } })
          }
          if (op === 'leave') return new Response(null, { status: 204 })
          if (op === 'fixture-agent') return Response.json({ ...agent, status: 'STOPPED' })
          throw Error('Unexpected fixture request')
        })
        await f.call('prepare')
        const result = await f.call('start')
        assert.equal(limits[0], 10000)
        assert.equal(result.startError, 'UPSTREAM_TIMEOUT')
        assert.equal(result.startHttp, 0)
        assert.equal(result.phase, 'uncertain')
        assert.equal(result.proof, undefined)
        assert.deepEqual(calls, ['join'], 'No cleanup request may delay the timeout response')
        assert.equal(f.deadline(), now + 500)
        now += 500
        await f.alarm()
        assert.equal(f.read().phase, 'stopped')
        assert.equal(f.read().proof, 'Status query: STOPPED')
        assert.equal(f.read().startError, 'UPSTREAM_TIMEOUT')
        assert.ok(limits.slice(1).every((ms) => ms === 5500))
        assert.equal(calls.filter((op) => op === 'join').length, 1)
        assert.equal(calls.filter((op) => op === 'leave').length, 1)
        await f.call('stop')
        assert.equal(calls.filter((op) => op === 'leave').length, 1)
      },
    )
  }
}

test('STT empty recovery list never confirms shutdown or erases the join error, even after a late match', async (t) => {
  const f = fixture('stt')
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let found = false
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const u = new URL(url)
    const op = u.pathname.split('/').pop()!
    calls.push(op)
    if (op === 'join') return Response.json({ reason: 'PrivateWord' }, { status: 503 })
    if (op === 'agents') {
      const list =
        found && u.searchParams.get('state') === '2'
          ? [{ agent_id: 'late-agent', status: 'RUNNING', channel: f.read().channel }]
          : []
      return Response.json({ data: { list } })
    }
    if (op === 'leave') return new Response(null, { status: 204 })
    if (op === 'late-agent') return Response.json({ agent_id: 'late-agent', status: 'STOPPED' })
    throw Error('Unexpected fixture request')
  })
  await f.call('prepare')
  await f.call('start')
  const pending = await f.call('stop')
  assert.equal(pending.phase, 'stopping')
  assert.equal(pending.lastHttp, 200)
  assert.equal(pending.reason, 'NO_MATCH')
  assert.equal(pending.startHttp, 503)
  assert.equal(pending.startError, 'HTTP_503')
  assert.equal(pending.leaveHttp, undefined)
  assert.equal(pending.proof, undefined)
  assert.ok(!terminal(pending))
  assert.equal(startupStats({ ...pending, startHttp: undefined, startError: undefined }).startHttp, '—')
  now += 3600000
  await f.alarm()
  assert.equal(f.deadline() - now, 3600000)
  assert.equal(recoveryDelay({ ...pending, agentId: 'known' }, now), 15000)
  assert.ok(!terminal(f.read()))
  now = f.deadline()
  found = true
  await f.alarm()
  const stopped = await f.call('status')
  assert.equal(stopped.phase, 'stopped')
  assert.equal(stopped.proof, 'Status query: STOPPED')
  assert.equal(stopped.startHttp, 503)
  assert.equal(stopped.startError, 'HTTP_503')
  assert.equal(stopped.leaveHttp, 204)
  assert.equal(stopped.lastHttp, 200)
  assert.equal(calls.filter((op) => op === 'join').length, 1)
  assert.equal(calls.filter((op) => op === 'leave').length, 1)
})

test('a timeout or a successful response without an ID stays uncertain on both engines', async (t) => {
  let timeout = true
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/join')) {
      if (timeout) throw new DOMException('private detail', 'TimeoutError')
      return Response.json({ error: { code: 'UNSUPPORTED_LANGUAGE', message: 'private input' } })
    }
    return Response.json({ data: { list: [] } })
  })
  for (const engine of ['stt', 'v2vt'] as const) {
    for (timeout of [true, false]) {
      const f = fixture(engine)
      await f.call('prepare')
      const run = await f.call('start')
      assert.ok(!terminal(run) && run.requested)
      assert.equal(run.reason, timeout ? 'UPSTREAM_TIMEOUT' : 'NO_MATCH')
      assert.equal(run.startError, timeout ? 'UPSTREAM_TIMEOUT' : 'UNSUPPORTED_LANGUAGE')
      assert.equal(run.startHttp, timeout ? 0 : 200)
      assert.equal(run.lastHttp, timeout ? 0 : 200)
      assert.equal(run.leaveHttp, undefined)
      assert.ok(run.startRequest, 'The snapshot must survive a join timeout')
      assert.doesNotMatch(JSON.stringify(run), /private/i)
      assert.equal(startupStats(run).startReason, timeout ? 'Timed out' : 'Unsupported language.')
      if (timeout) {
        await f.alarm()
        assert.equal(f.read().reason, 'NO_MATCH')
        assert.equal(f.read().startError, 'UPSTREAM_TIMEOUT')
      }
    }
  }
})

test('HTTP gateway timeouts retain an explicit timeout diagnosis while cleanup remains pending', async (t) => {
  let http = 408
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    url.endsWith('/join') ? Response.json({}, { status: http }) : Response.json({ data: { list: [] } }),
  )
  for (const engine of ['v2vt', 'stt'] as const) {
    for (http of [408, 504]) {
      const f = fixture(engine)
      await f.call('prepare')
      const r = await f.call('start')
      assert.equal(r.startHttp, http)
      assert.ok(isStartTimeout(r.startError))
      assert.equal(startupStats(r).startReason, 'Timed out')
      assert.ok(!terminal(r))
      assert.ok(r.requested)
    }
  }
})
