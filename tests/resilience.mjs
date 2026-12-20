// Real tests run only with local approval, never as part of npm test.
import { chromium } from 'playwright-core'
import { resolve } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const [state, audioA, audioB, output] = process.argv.slice(2)
if (!output || process.env.CI || process.env.TINGYI_REAL_TEST !== 'yes')
  throw Error('Real test not enabled')
if (resolve(output).startsWith(resolve('.') + '/')) throw Error('Use a private report location')
const url = 'http://127.0.0.1:4173'
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--use-file-for-fake-audio-capture=' + resolve(audioA),
    '--disable-background-timer-throttling',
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
const [a, b] = await Promise.all([ctx.newPage(), ctx.newPage()])
const report = { started: Date.now(), browser: browser.version(), progress: [] }
const delay = (n) => new Promise((r) => setTimeout(r, n))
const ids = []
const api = async (op, id) => {
  const response = await ctx.request.post(url + '/api/' + op, {
    headers: { Origin: url, 'X-TingYi': '1' },
    data: { id },
    timeout: 17000,
  })
  if (!response.ok()) throw Error('Supervisor HTTP ' + response.status())
  return response.json()
}
const snapshot = (p) =>
  p.evaluate(() => {
    const n = (k) => Number(document.querySelector('[data-stat="' + k + '"]')?.textContent || 0)
    return {
      time: Date.now(),
      original: n('original'),
      translation: n('translation'),
      messages: n('messages'),
      bytes: n('bytes'),
      switches: n('switches'),
      unsaved: n('unsaved'),
      gap: n('gaps'),
      status: document.querySelector('.status').textContent,
    }
  })
const start = async (p) => {
  await p.goto(url, { waitUntil: 'networkidle' })
  await p.locator('.rail').getByRole('button', { name: 'Settings' }).click()
  await p.getByRole('button', { name: 'Check SDKs' }).click()
  await p.keyboard.press('Escape')
  await p.waitForFunction(
    () => document.querySelector('[data-stat=sdk]') || document.querySelector('aside'),
  )
  if (!(await p.locator('[data-stat=sdk]').count())) throw Error('SDK preflight')
  if (p === b)
    await p.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const audio = new AudioContext()
        await audio.resume()
        const dest = audio.createMediaStreamDestination()
        const src = audio.createBufferSource()
        src.buffer = await audio.decodeAudioData(await (await fetch('/fixture.wav')).arrayBuffer())
        src.connect(dest)
        src.loop = true
        src.start()
        return dest.stream
      }
    })
  if (process.env.TINGYI_PREFLIGHT === 'yes') {
    await p.getByRole('button', { name: 'Test microphone' }).click()
    await p.waitForFunction(
      () => Number(document.querySelector('[data-stat=nonzero]')?.textContent) > 0,
      null,
      { timeout: 17000 },
    )
    await p.getByRole('button', { name: 'End test' }).click()
    return
  }
  await p.getByRole('button', { name: 'Start Translation' }).click({ timeout: 5000 })
  await p.waitForFunction(() => sessionStorage.getItem('tyLast'), null, { timeout: 11000 })
  const id = await p.evaluate(() => sessionStorage.getItem('tyLast'))
  ids.push(id)
  await p.waitForFunction(
    () =>
      document.querySelector('[data-stat=remote]')?.textContent === 'running' ||
      document.querySelector('.status')?.textContent === 'Microphone off',
    null,
    { timeout: 40000 },
  )
  report[p === a ? 'startA' : 'startB'] = await p.evaluate(() => ({
    phase: document.querySelector('.status').textContent,
    alert: document.querySelector('aside')?.textContent,
    remote: document.querySelector('[data-stat=remote]')?.textContent,
    inputs: document.querySelector('[data-stat=windows]')?.textContent,
  }))
  return id
}
async function closeById(id) {
  let r = await api('stop', id)
  for (let i = 0; i < 15 && !['stopped', 'rejected', 'cancelled'].includes(r.phase); i++) {
    await delay(1500)
    r = await api('status', id)
  }
  return { phase: r.phase, proof: r.proof }
}
try {
  await b.route(url + '/fixture.wav', (route) =>
    route.fulfill({ path: resolve(audioB), contentType: 'audio/wav' }),
  )
  const bId = await start(b),
    aId = await start(a)
  if (process.env.TINGYI_PREFLIGHT === 'yes') throw new Error('PREFLIGHT_OK')
  assert.ok(report.startA.remote === 'running' && report.startB.remote === 'running')
  const [ra, rb, retry] = await Promise.all([api('status', aId), api('status', bId), api('start', aId)])
  report.distinct =
    aId !== bId && ra.agentId !== rb.agentId && ra.uid !== rb.uid && ra.channel !== rb.channel
  report.sameId = retry.agentId === ra.agentId && !!ra.agentId
  assert.ok(report.distinct && report.sameId)
  await Promise.all(
    [a, b].map((p) =>
      p.waitForFunction(
        () => Number(document.querySelector('[data-stat=translation]')?.textContent) > 0,
        null,
        { timeout: 29500 },
      ),
    ),
  )
  report.beforeA = await snapshot(a)
  report.beforeB = await snapshot(b)
  report.crash = Date.now()
  const cdp = await ctx.newCDPSession(a)
  void cdp.send('Page.crash').catch(() => {})
  for (let i = 0; i < 43; i++) {
    await delay(2000)
    const r = await api('status', aId)
    const bStat = await snapshot(b)
    report.progress.push({ ...bStat, other: r.phase })
    if (r.phase === 'stopped') break
  }
  const [ra2, rb2] = await Promise.all([api('status', aId), api('status', bId)])
  report.independentStop = ra2.phase === 'stopped' && ra2.proof === 'Status query: STOPPED'
  report.otherContinued =
    rb2.phase === 'running' && report.progress.at(-1).translation > report.beforeB.translation
  await b.getByRole('button', { name: 'Stop Translation' }).click()
  await b.waitForFunction(
    () => document.querySelector('.status')?.textContent === 'Microphone off',
    null,
    { timeout: 35000 },
  )
  assert.ok(report.independentStop && report.otherContinued)
  report.passed = true
} catch (e) {
  if (e.message === 'PREFLIGHT_OK') report.preflight = true
  else {
    report.failure = e.name
    process.exitCode = 1
  }
} finally {
  report.cleanup = await Promise.all(ids.map((id) => closeById(id).catch(() => ({ phase: 'unknown' }))))
  await browser.close()
  await writeFile(output, JSON.stringify(report, null, 2), { mode: 0o600 })
  console.log({ ...report, progress: report.progress.length })
}
