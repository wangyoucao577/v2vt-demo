import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from '../worker/provider.ts'
import { confirm, type Run } from '../worker/lifecycle.ts'
import { connectionState } from '../src/connections.ts'

const run: Run = {
  id: 'trial',
  name: 'fixture',
  channel: 'fixture',
  engine: 'stt',
  uid: 11,
  agent: 22,
  source: 'en-US',
  target: 'zh-CN',
  heartbeat: 0,
  created: 0,
  phase: 'running',
}

test('STT recovers a lost join only from one complete channel-scoped result', async (t) => {
  let mode = 'empty'
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const u = new URL(url)
    assert.equal(init.method, 'GET')
    assert.equal(u.searchParams.get('channel'), run.channel)
    const state = u.searchParams.get('state')
    const list = []
    if (mode !== 'empty' && state === '5')
      list.push({
        agent_id: 'fixture-agent',
        status: 'RECOVERING',
        channel: mode === 'foreign' ? 'other' : run.channel,
      })
    if (mode === 'ambiguous' && state === '1')
      list.push({ agent_id: 'another-agent', status: 'STARTING' })
    return Response.json({ data: { list }, meta: mode === 'partial' ? { cursor: 'more' } : {} })
  })
  const lookup = () => request('find', run, 'fixture', 'fixture')
  assert.equal((await lookup()).id, undefined)
  mode = 'one'
  assert.equal((await lookup()).id, 'fixture-agent')
  for (mode of ['foreign', 'ambiguous', 'partial']) assert.equal((await lookup()).id, undefined)
})

test('STT requires a matching stopped observation, including when live status disappears', async (t) => {
  const r = { ...run, agentId: 'fixture-agent' }
  let stopped = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const u = new URL(url)
    if (u.pathname.endsWith('/leave')) {
      assert.equal(init.method, 'POST')
      return new Response(null, { status: 200 })
    }
    if (u.pathname.endsWith('/agents')) {
      assert.equal(u.searchParams.get('state'), '4')
      return Response.json({
        data: { list: [{ agent_id: stopped ? r.agentId : 'another-agent', status: 'STOPPED' }] },
      })
    }
    return new Response(null, { status: 404 })
  })
  assert.equal(confirm(r, await request('leave', r, 'fixture', 'fixture'), 10), false)
  assert.equal(confirm(r, await request('query', r, 'fixture', 'fixture'), 10), false)
  assert.equal(confirm(r, { id: r.agentId, state: 'FAILED' }, 10), false)
  stopped = true
  assert.equal(confirm(r, await request('query', r, 'fixture', 'fixture'), 20), true)
  assert.equal(r.phase, 'stopped')
})
test('RTC-only sessions classify disconnects without an RTM state', () => {
  assert.equal(connectionState(true, 'CONNECTED'), 'connected')
  assert.equal(connectionState(false, 'CONNECTED'), 'offline')
  assert.equal(connectionState(true, 'RECONNECTING'), 'rtc')
})
