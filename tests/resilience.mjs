// Real tests run only with local approval, never as part of npm test.
import { chromium } from 'playwright-core'
import { resolve } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const [state, audioA, audioB, output] = process.argv.slice(2)
if (!output || process.env.CI || process.env.TINGYI_REAL_TEST !== 'yes')
  throw Error('Real test not enabled')
if (resolve(output).startsWith(resolve('.') + '/')) throw Error('Use a private report location')
const port = process.env.TINGYI_PORT || '4173'
if (!/^[0-9]{4,5}$/.test(port)) throw Error('Invalid local port')
const url = 'http://127.0.0.1:' + port
const handoff = process.env.TINGYI_HANDOFF === 'yes'
const references = handoff
  ? await Promise.all(
      [audioA, audioB].map(async (f) => {
        const data = JSON.parse(await readFile(f.replace(/\.wav$/, '.json'), 'utf8'))
        return (data.timeline || data).map((c) => c.words).join(' ')
      }),
    )
  : []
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
  if (handoff) await p.getByLabel('Original', { exact: true }).check()
  await p.getByRole('button', { name: 'Start Translation' }).click({ timeout: 5000 })
  await p.waitForFunction(() => sessionStorage.getItem('tyLast'), null, { timeout: 11000 })
  const id = await p.evaluate(() => sessionStorage.getItem('tyLast'))
  ids.push(id)
  await p.waitForFunction(
    () =>
      document.querySelector('[data-stat=remote]')?.textContent === 'running' ||
      (document.querySelector('aside') && !document.querySelector('button.stop')),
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
async function compareStreams(page) {
  return page.evaluate(async (refs) => {
    const open = indexedDB.open('tingyi-checks')
    const db = await new Promise((ok, fail) => {
      open.onsuccess = () => ok(open.result)
      open.onerror = fail
    })
    const request = db
      .transaction('captions')
      .objectStore('captions')
      .index('run')
      .getAll(sessionStorage.getItem('tyLast'))
    const rows = await new Promise((ok, fail) => {
      request.onsuccess = () => ok(request.result)
      request.onerror = fail
    })
    db.close()
    rows.sort((a, b) => a.order - b.order)
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
    const seq = norm(
      rows
        .filter((r) => r.original?.final)
        .map((r) => r.original.text)
        .join(' '),
    )
    const overlap = refs.map((reference) => {
      const target = norm(reference)
      let count = 0
      for (let i = 0; i + 12 <= seq.length; i++) if (target.includes(seq.slice(i, i + 12))) count++
      return count
    })
    const pairs = rows.filter((r) => r.original?.final && r.translation?.final)
    const displayed = pairs.filter((r) =>
      ['original', 'translation'].every(
        (side) =>
          document.querySelector('article p[data-row="' + r.order + '"][data-side="' + side + '"]')
            ?.textContent === r[side].text,
      ),
    ).length
    return { rows: rows.length, paired: pairs.length, displayed, overlap }
  }, references)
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
  if (handoff) {
    report.firstCheck = await compareStreams(a)
    report.secondCheck = await compareStreams(b)
    report.reload = Date.now()
    await a.reload({ waitUntil: 'domcontentloaded' })
    await a.waitForFunction(
      () => Number(document.querySelector('[data-stat=translation]')?.textContent) > 0,
      null,
      { timeout: 28000 },
    )
    report.afterReload = await snapshot(a)
    report.duringReloadB = await snapshot(b)
    const current = await api('status', aId)
    report.reusedAfterReload = ra.agentId === current.agentId && current.epoch === 2
    await a.getByRole('button', { name: 'Stop Translation' }).click()
    await a.waitForFunction(
      () => document.querySelector('.status')?.textContent === 'Microphone off',
      null,
      { timeout: 32000 },
    )
    report.afterStopB = await snapshot(b)
    await b.waitForFunction(
      (previous) => Number(document.querySelector('[data-stat=translation]')?.textContent) > previous,
      report.afterStopB.translation,
      { timeout: 16000 },
    )
    report.progress.push(await snapshot(b))
    const [ra2, rb2] = await Promise.all([api('status', aId), api('status', bId)])
    report.independentStop = ra2.phase === 'stopped' && ra2.proof === 'Status query: STOPPED'
    report.otherContinued =
      rb2.phase === 'running' && report.progress.at(-1).translation > report.afterStopB.translation
    report.finalA = await compareStreams(a)
  } else {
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
  }
  await b.getByRole('button', { name: 'Stop Translation' }).click()
  await b.waitForFunction(
    () => document.querySelector('.status')?.textContent === 'Microphone off',
    null,
    { timeout: 35000 },
  )
  assert.ok(report.independentStop && report.otherContinued)
  if (handoff) {
    report.finalB = await compareStreams(b)
    assert.ok(report.reusedAfterReload && report.afterReload.time - report.reload <= 15000)
    for (const [data, index] of [
      [report.firstCheck, 0],
      [report.secondCheck, 1],
      [report.finalA, 0],
      [report.finalB, 1],
    ]) {
      assert.ok(data.rows > 0 && data.displayed === data.paired && data.paired > 0)
      assert.ok(data.overlap[index] > 0 && data.overlap[1 - index] === 0)
    }
  }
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
