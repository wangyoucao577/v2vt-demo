import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { SttStream } from '../poc/stt/stream.ts'
import { Trial, joinBody, type Service, type State } from '../poc/stt/task.ts'

const scope = { run: 'example', channel: 'sample', uid: 11, bot: 22, source: 'en-US', target: 'zh-CN' }
const packet = (body: unknown) => gzipSync(JSON.stringify(body))
const base = { uid: 11, sentenceId: 34, offset: 123, duration: 500, textTs: 3, isFinal: true }
const original = {
  ...base,
  language: 'en-US',
  results: [
    { text: 'First ', isFinal: true },
    { text: 'draft', isFinal: false },
  ],
}
const translation = {
  ...base,
  results: [
    { language: 'zh-CN', texts: ['第', '一'], isFinal: true },
    { language: 'ja-JP', texts: ['別'], isFinal: true },
    { language: 'zh-CN', texts: ['稿'], isFinal: true },
  ],
}

test('STT gzip: translation first, mixed segments, correction, duplicates and final protection', async () => {
  const stream = new SttStream(scope)
  const send = (body: unknown) => stream.receive('sample', 22, packet(body))
  const read = () => [...stream.rows.values()][0]
  await Promise.all([send({ translation }), send({ transcript: original })])
  assert.equal(stream.rows.size, 1)
  assert.equal(read().translation?.text, '第一稿')
  assert.ok(read().translation?.final)
  assert.equal(read().original?.text, 'First draft')
  assert.equal(read().original?.final, false)
  const update = {
    transcript: { ...original, textTs: 4, results: [{ text: 'First version', isFinal: true }] },
  }
  await send(update)
  await send(update)
  await send({ transcript: { ...original, textTs: 5 } })
  assert.equal(read().original?.text, 'First version')
  assert.equal(read().original?.start, 123)
  assert.equal(read().original?.duration, 500)
  assert.equal(stream.counts.duplicate, 1)
  assert.equal(stream.counts.stale, 1)
  await send({ transcript: { ...original, sentenceId: 35 } })
  assert.equal(stream.rows.size, 2)
})

test('STT rejects foreign, ambiguous, empty, malformed, oversized and late frames', async () => {
  const stream = new SttStream(scope)
  const send = (body: unknown) => stream.receive('sample', 22, packet(body))
  await stream.receive('other', 22, packet({ translation }))
  await stream.receive('sample', 11, packet({ translation }))
  for (const patch of [{ uid: 12 }, { sentenceId: undefined }, { results: [] }, { language: 'ja-JP' }])
    await send({ transcript: { ...original, ...patch } })
  await send({ transcript: original, translation })
  await send({ translation: { ...translation, results: [translation.results[1]] } })
  await stream.receive('sample', 22, new Uint8Array([1]))
  await stream.receive('sample', 22, gzipSync('{invalid'))
  await send({ text: 'x'.repeat(70000) })
  assert.equal(stream.counts.filtered, 8)
  assert.equal(stream.counts.invalid, 3)
  assert.equal(stream.rows.size, 0)
  const late = send({ translation })
  stream.close()
  await late
  await send({ translation })
  assert.equal(stream.rows.size, 0)
})

test('STT request is bilingual, subscribes to the only source and uses a nonzero idle timeout', () => {
  const body = joinBody(scope)
  assert.deepEqual(body.languages, ['en-US'])
  assert.deepEqual(body.translateConfig.languages, [{ source: 'en-US', target: ['zh-CN'] }])
  assert.deepEqual(body.rtcConfig.subscribeAudioUids, ['11'])
  assert.equal(body.rtcConfig.pubBotUid, '22')
  assert.ok(body.rtcConfig.enableJsonProtocol && body.maxIdleTime > 0)
  const auto = joinBody({ ...scope, source: 'auto', target: 'ja-JP' })
  assert.deepEqual(auto.languages, ['auto'])
  assert.deepEqual(auto.translateConfig.languages, [{source:'auto',target:['ja-JP']}])
  assert.throws(() => joinBody({ ...scope, target: 'auto' }))
  assert.throws(() => joinBody({ ...scope, bot: 11 }))
  assert.throws(() => joinBody({ ...scope, target: 'en-US' }))
})

function service() {
  const calls: string[] = []
  const id = 'fixture'
  let status: State = 'RUNNING'
  const api: Service = {
    async join() {
      calls.push('join')
      return { agent_id: id, status }
    },
    async query() {
      calls.push('query')
      return { agent_id: id, status }
    },
    async leave() {
      calls.push('leave')
      status = 'STOPPING'
    },
    async list(channel, state) {
      assert.equal(channel, scope.channel)
      return state === status ? [{ agent_id: id, status }] : []
    },
  }
  return {
    api,
    calls,
    set: (s: State) => {
      status = s
    },
  }
}

test('concurrent starts and stops submit once and wait for matching STOPPED', async () => {
  const { api, calls, set } = service()
  const task = new Trial(scope, api)
  await Promise.all([task.start(), task.start()])
  assert.equal(task.phase, 'running')
  assert.deepEqual(await Promise.all([task.stop(), task.stop()]), [false, false])
  assert.equal(task.phase, 'unconfirmed')
  set('STOPPED')
  assert.ok(await task.stop())
  await task.start()
  assert.equal(task.phase, 'stopped')
  assert.deepEqual(calls, ['join', 'query', 'leave', 'query', 'query'])
})

test('lost join: find a unique recovering task without resubmitting or acting on ambiguous lists', async () => {
  const { api, calls, set } = service()
  const list = api.list
  api.join = async () => {
    calls.push('join')
    throw Error('timeout')
  }
  const task = new Trial(scope, api)
  await task.start()
  await task.start()
  api.list = async () => []
  assert.equal(await task.stop(), false)
  api.list = async (_, status) => [{ agent_id: status, status }]
  assert.equal(await task.stop(), false)
  assert.deepEqual(calls, ['join'])
  api.list = list
  set('RECOVERING')
  assert.equal(await task.stop(), false)
  assert.deepEqual(calls, ['join', 'query', 'leave', 'query'])
  set('STOPPED')
  assert.ok(await task.stop())
})

test('missing status, mismatched identity and ambiguous failure cannot confirm a stop', async () => {
  const { api, calls, set } = service()
  const task = new Trial(scope, api)
  await task.start()
  set('FAILED')
  assert.equal(await task.stop(), false)
  api.query = async () => ({ agent_id: 'foreign', status: 'STOPPED' })
  assert.equal(await task.stop(), false)
  api.query = async () => {
    throw Error('not found')
  }
  assert.equal(await task.stop(), false)
  assert.ok(!calls.includes('leave'))
})

test('Auto accepts a detected source language while keeping UID and target filters', async () => {
  const stream = new SttStream({ ...scope, source: 'auto' })
  const send = (body: unknown) => stream.receive('sample', 22, packet(body))
  await send({ transcript: { ...original, language:'fr-FR' } })
  await send({ transcript: { ...original, uid:99 } })
  await send({ translation: { ...translation, results: [translation.results[1]] } })
  assert.equal([...stream.rows.values()][0].original?.language, 'fr-FR')
  assert.equal(stream.counts.filtered, 2)
})
