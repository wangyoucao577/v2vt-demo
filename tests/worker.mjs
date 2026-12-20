import { localWorker } from '../tools/runtime.mjs'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
const key = () => randomBytes(16).toString('hex')
test('local Workers runtime: isolated, idempotent, reconciles lost join responses', async () => {
  const env = { AGORA_APP_ID: key(), AGORA_APP_CERTIFICATE: key() }
  const { act, mf } = await localWorker({ live: true, adapter: 'tests/fixture.mjs' }, env)
  try {
    const a = { id: key(), source: 'en-US' },
      b = { id: key(), source: 'en-US' }
    const unauth = await mf.dispatchFetch('http://localhost/api/config')
    assert.equal(unauth.status, 403)
    const [left, right] = await Promise.all([act('prepare', a), act('prepare', b)])
    assert.equal(left.status, 200)
    assert.ok(left.body.rtc.startsWith('007') && left.body.rtm.startsWith('007'))
    assert.notEqual(left.body.channel, right.body.channel)
    assert.notEqual(left.body.uid, right.body.uid)
    assert.ok(!JSON.stringify(left.body).includes(env.AGORA_APP_CERTIFICATE))
    const [x, y, z] = await Promise.all([act('start', a), act('start', a), act('start', b)])
    assert.equal(x.body.phase, 'running')
    assert.equal(x.body.agentId, y.body.agentId)
    assert.notEqual(z.body.agentId, x.body.agentId)
    const handoff = { ...a, epoch: 1, claim: key() }
    const resumed = await act('resume', handoff)
    assert.equal(resumed.status, 200)
    assert.equal(resumed.body.epoch, 2)
    assert.equal(resumed.body.channel, left.body.channel)
    assert.equal((await act('resume', handoff)).body.epoch, 2)
    assert.equal((await act('resume', { ...handoff, claim: key() })).status, 409)
    assert.equal((await act('heartbeat', { ...a, epoch: 1 })).status, 409)
    assert.equal((await act('stop', { ...a, epoch: 1 })).status, 409)
    assert.equal((await act('status', a)).body.phase, 'running')
    const renewal = await act('renew', { ...a, epoch: 2 })
    assert.ok(renewal.body.rtc.startsWith('007') && renewal.body.rtm.startsWith('007'))
    assert.equal(renewal.body.uid, left.body.uid)
    assert.equal((await act('stop', a)).body.phase, 'stopped')
    assert.equal((await act('start', a)).body.phase, 'stopped')
    assert.equal((await act('renew', { ...a, epoch: 2 })).status, 409)
    assert.equal((await act('status', b)).body.phase, 'running')
    assert.equal((await act('stop', b)).body.phase, 'stopped')
    const lost = { id: key(), source: 'auto' }
    await act('prepare', lost)
    const unknown = await act('start', lost)
    assert.equal(unknown.body.phase, 'stopped')
    assert.equal(unknown.body.stopAttempts, 1)
    const late = { id: key(), source: 'en-US' }
    assert.equal((await act('stop', late)).body.phase, 'cancelled')
    assert.equal((await act('prepare', late)).status, 409)
    assert.equal((await act('start', late)).body.phase, 'cancelled')
  } finally {
    await mf.dispose()
  }
})
