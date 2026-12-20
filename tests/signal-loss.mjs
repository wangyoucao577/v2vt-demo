// Live integration test. Only the test page is affected. No system routes change.
import { chromium } from 'playwright-core'
import { resolve } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
const [port, state, audio, output] = process.argv.slice(2)
if (!output || process.env.CI || process.env.TINGYI_REAL_TEST !== 'yes' || !/^\d{4,5}$/.test(port))
  throw Error('Local opt-in required')
if (resolve(output).startsWith(resolve('.') + '/')) throw Error('Use private output')
const url = 'http://127.0.0.1:' + port
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--use-file-for-fake-audio-capture=' + resolve(audio) + '%noloop',
  ],
})
const ctx = await browser.newContext({ permissions: ['microphone'] })
await ctx.addCookies([
  {
    name: 'ty',
    url,
    httpOnly: true,
    sameSite: 'Strict',
    value: await readFile(resolve(state, 'local-session'), 'utf8'),
  },
])
const p = await ctx.newPage()
const result = { time: Date.now(), browser: browser.version(), samples: [] }
const button = (name) => p.getByRole('button', { name, exact: true })
let id
const api = async (op) => {
  const response = await ctx.request.post(url + '/api/' + op, {
    headers: { Origin: url, 'X-TingYi': '1' },
    data: { id },
    timeout: 16000,
  })
  if (!response.ok()) throw Error()
  return response.json()
}
await p.addInitScript(() => {
  const probe = (window.faultProbe = { peers: [], paused: false, opened: 0, dropped: 0, frames: 0 })
  window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
    construct(Target, args) {
      const pc = Reflect.construct(Target, args)
      probe.peers.push(pc)
      return pc
    },
  })
  window.WebSocket = new Proxy(window.WebSocket, {
    construct(Target, args) {
      const ws = Reflect.construct(Target, args)
      const phase = document.querySelector('.status')?.textContent
      if (phase === 'Signing in to RTM' || phase === 'Subscribing to captions') {
        probe.opened++
        ws.addEventListener(
          'message',
          (event) => {
            probe.frames++
            if (probe.paused) {
              event.stopImmediatePropagation()
              probe.dropped++
            }
          },
          true,
        )
      }
      return ws
    },
  })
})
const snapshot = () =>
  p.evaluate(() => {
    const probe = window.faultProbe
    const values = Object.fromEntries(
      [...document.querySelectorAll('[data-stat]')]
        .filter((n) => !['uid', 'agent', 'channel'].includes(n.dataset.stat))
        .map((n) => [n.dataset.stat, n.textContent]),
    )
    return {
      time: Date.now(),
      phase: document.querySelector('.status').textContent,
      signal: document.querySelector('.meter b')?.textContent,
      alert: document.querySelector('aside')?.textContent,
      opened: probe.opened,
      dropped: probe.dropped,
      ws: probe.frames,
      values,
    }
  })
async function sample(stage, ms, until) {
  const start = Date.now()
  do {
    const x = await snapshot()
    result.samples.push({ ...x, stage })
    if (x.phase === 'Microphone off') throw Error('Early stop')
    if (until?.(x)) return x
    await wait(300)
  } while (Date.now() - start < ms)
  return undefined
}
const sender = (enable) =>
  p.evaluate(async (enable) => {
    const t = window.faultProbe
    if (!enable) {
      t.sender = t.peers.flatMap((p) => p.getSenders()).find((s) => s.track?.kind === 'audio')
      if (!t.sender) return false
      t.original = t.sender.track
    }
    await t.sender.replaceTrack(enable ? t.original : null)
    return t.sender.track === (enable ? t.original : null)
  }, enable)
try {
  await p.goto(url, { waitUntil: 'networkidle' })
  await p.getByLabel('Original', { exact: true }).check()
  await button('Start Translation').click()
  await p.waitForFunction(() => sessionStorage.getItem('tyLast'))
  id = await p.evaluate(() => sessionStorage.getItem('tyLast'))
  await p.waitForFunction(
    () => document.querySelector('[data-stat=remote]')?.textContent === 'running',
    null,
    { timeout: 35000 },
  )
  result.silent = Date.now()
  await sample('silent', 30000)
  const silent = result.samples.filter((x) => x.time - result.silent <= 10000)
  result.silenceDetected = silent.some(
    (x) => x.signal === 'Zero samples' && Number(x.values.windows) > 0 && Number(x.values.nonzero) === 0,
  )
  result.silenceSustained = result.samples.every((x) => Number(x.values.nonzero) === 0)
  const ready = await sample(
    'speaking',
    42000,
    (x) =>
      Number(x.values.translation) > 0 && Number(x.values.bytes) > 0 && x.signal === 'Sound detected',
  )
  if (!ready) throw Error('No speech before fault')
  result.before = ready
  if (!ready.opened || !ready.ws) throw Error('RTM socket not observed')
  result.cut = Date.now()
  await p.evaluate(() => {
    window.faultProbe.paused = true
  })
  await sample('no-captions', 12800)
  result.restore = Date.now()
  await p.evaluate(() => {
    window.faultProbe.paused = false
  })
  const cut = result.samples.filter((x) => x.stage === 'no-captions')
  const warning = cut.find((x) => x.alert?.includes('no captions'))
  result.noCaptionsMs = warning ? warning.time - result.cut : null
  result.dropped = cut.at(-1).dropped
  result.uploadBytes = Number(cut.at(-1).values.bytes) - Number(ready.values.bytes)
  result.unexpectedCaptions = Number(cut.at(-1).values.messages) - Number(cut[0].values.messages)
  const resumed = await sample(
    'resuming',
    15000,
    (x) =>
      Number(x.values.messages) > Number(cut.at(-1).values.messages) && x.signal === 'Sound detected',
  )
  if (!resumed) throw Error('No captions after restoration')
  result.resumedMs = resumed.time - result.restore
  await sample('before-stall', 2500)
  result.stall = Date.now()
  if (!(await sender(false))) throw Error('Sender unavailable')
  await sample('no-upload', 12200)
  const stalled = result.samples.filter((x) => x.stage === 'no-upload')
  const signal = stalled.find((x) => x.alert?.includes('upload stalled'))
  result.noUploadMs = signal ? signal.time - result.stall : null
  result.samplesWhileStalled = Number(stalled.at(-1).values.nonzero) - Number(stalled[0].values.nonzero)
  result.restoreAudio = Date.now()
  if (!(await sender(true))) throw Error('Sender did not resume')
  const returned = await sample(
    'restoring-input',
    17000,
    (x) =>
      Number(x.values.bytes) > Number(stalled.at(-1).values.bytes) &&
      Number(x.values.translation) > Number(stalled.at(-1).values.translation),
  )
  result.restoredInputMs = returned ? returned.time - result.restoreAudio : null
  await sample('tail', 3000)
  result.stop = Date.now()
  await button('Stop Translation').click()
  await p.waitForFunction(
    () => document.querySelector('.status').textContent === 'Microphone off',
    null,
    { timeout: 35000 },
  )
  result.after = await snapshot()
  assert.ok(result.silenceDetected && result.silenceSustained)
  assert.ok(
    result.noCaptionsMs !== null &&
      result.noCaptionsMs <= 10000 &&
      result.dropped > 0 &&
      result.uploadBytes > 0 &&
      result.unexpectedCaptions === 0,
  )
  assert.ok(
    result.noUploadMs !== null &&
      result.noUploadMs <= 10000 &&
      result.samplesWhileStalled > 0 &&
      returned,
  )
  result.passed = true
} catch (e) {
  result.failure = e.name
  result.last = await snapshot().catch(() => null)
  process.exitCode = 1
} finally {
  try {
    if (id) {
      let r = await api('stop')
      for (let i = 0; i < 15 && r.phase !== 'stopped'; i++) {
        await wait(1500)
        r = await api('status')
      }
      result.terminal = r.phase
      result.proof = r.proof
      if (r.phase !== 'stopped') process.exitCode = 1
    }
  } finally {
    await browser.close()
    await writeFile(output, JSON.stringify(result, null, 2), { mode: 0o600 })
    const { samples, after, before, last, ...summary } = result
    console.log({ ...summary, pointCount: samples.length, stage: samples.at(-1)?.stage })
  }
}
