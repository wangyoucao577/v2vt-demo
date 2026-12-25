import { localWorker } from '../tools/runtime.mjs'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
const key = () => randomBytes(16).toString('hex')
const configFields = ['configured', 'enabled', 'github', 'local', 'pairs', 'provider']
const ticketFields = ['agent', 'appId', 'channel', 'epoch', 'rtc', 'rtm', 'uid']

async function checkFields(name, response, fields) {
  assert.equal(response.status, 200)
  const actual = Object.keys(response.body).sort()
  assert.ok(JSON.stringify(actual) === JSON.stringify(fields), name + ' response fields changed')
  const dir = process.env.TINGYI_SCREENSHOTS
  if (dir) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const data = { status: response.status, fields: actual }
    await writeFile(join(dir, 'F31-' + name + '.json'), JSON.stringify(data, null, 2), { mode: 0o600 })
  }
}

test('unconfigured preview exposes status and denies preparation', async () => {
  const { act, mf } = await localWorker({ adapter: 'tests/fixture.mjs' }, {})
  try {
    const result = await act('config', {})
    await checkFields('preview', result, configFields)
    assert.ok(result.body.configured === false && result.body.enabled === false)
    const denied = await act('prepare', { id: key(), source: 'en-US', target: 'zh-CN' })
    assert.equal(denied.status, 422)
    assert.equal(Object.keys(denied.body).length, 0)
  } finally {
    await mf.dispose()
  }
})

test('local Workers runtime: isolated, idempotent, reconciles lost join responses', async () => {
  const env = { AGORA_APP_ID: key(), AGORA_APP_CERTIFICATE: key() }
  const { act, mf } = await localWorker({ live: true, adapter: 'tests/fixture.mjs' }, env)
  try {
    const config = await act('config', {})
    await checkFields('configured', config, [...configFields, 'sttPairs'])
    assert.ok(config.body.configured === true && config.body.enabled === true)
    const excludesFixtureSecret = (response) =>
      !JSON.stringify(response.body).includes(env.AGORA_APP_CERTIFICATE)
    assert.ok(excludesFixtureSecret(config))
    const a = { id: key(), source: 'en-US' },
      b = { id: key(), source: 'en-US' }
    const unauth = await mf.dispatchFetch('http://localhost/api/config')
    assert.equal(unauth.status, 403)
    const [left, right] = await Promise.all([act('prepare', a), act('prepare', b)])
    await checkFields('prepare', left, ticketFields)
    assert.ok(excludesFixtureSecret(left) && excludesFixtureSecret(right))
    assert.ok(left.body.rtc.startsWith('007') && left.body.rtm.startsWith('007'))
    assert.notEqual(left.body.channel, right.body.channel)
    assert.notEqual(left.body.uid, right.body.uid)
    const [x, y, z] = await Promise.all([act('start', a), act('start', a), act('start', b)])
    assert.equal(x.body.phase, 'running')
    assert.equal(x.body.agentId, y.body.agentId)
    assert.notEqual(z.body.agentId, x.body.agentId)
    const handoff = { ...a, epoch: 1, claim: key() }
    const resumed = await act('resume', handoff)
    await checkFields('resume', resumed, ticketFields)
    assert.ok(excludesFixtureSecret(resumed))
    assert.equal(resumed.body.epoch, 2)
    assert.equal(resumed.body.channel, left.body.channel)
    assert.equal((await act('resume', handoff)).body.epoch, 2)
    assert.equal((await act('resume', { ...handoff, claim: key() })).status, 409)
    assert.equal((await act('heartbeat', { ...a, epoch: 1 })).status, 409)
    assert.equal((await act('stop', { ...a, epoch: 1 })).status, 409)
    assert.equal((await act('status', a)).body.phase, 'running')
    const renewal = await act('renew', { ...a, epoch: 2 })
    await checkFields('renew', renewal, ticketFields)
    assert.ok(excludesFixtureSecret(renewal))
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
