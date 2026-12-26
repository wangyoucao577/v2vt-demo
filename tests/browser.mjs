import { chooseLanguage } from './selection.mjs'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { writeFile, readFile } from 'node:fs/promises'
import { spawn, execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { watchTranslation } from './interface-continuity.mjs'
import { createHash } from 'node:crypto'
const { values: opt } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:4173' },
    audio: { type: 'string' },
    mode: { type: 'string', default: 'mic' },
    report: { type: 'string' },
    duration: { type: 'string', default: '6' },
    scenario: { type: 'string', default: 'ordinary' },
    repeat: { type: 'string', default: '1' },
    speaker: { type: 'string' },
    physical: { type: 'boolean' },
    auto: { type: 'boolean' },
    screenshot: { type: 'string' },
    offline: { type: 'boolean' },
    state: { type: 'string' },
    headed: { type: 'boolean' },
    target: { type: 'string' },
    source: { type: 'string' },
    timeline: { type: 'string' },
    transcript: { type: 'string' },
    switch: { type: 'boolean' },
    'switch-ui': { type: 'boolean' },
    cycles: { type: 'boolean' },
    'hidden-captions': { type: 'boolean' },
  },
})
if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(opt.url)) throw Error('Only loopback tests allowed')
if (!['mic', 'link', 'live'].includes(opt.mode)) throw Error('Unknown mode')
if (opt.speaker && !opt.physical) throw Error('Speaker requires a physical microphone')
if (opt.physical && opt.audio) throw Error('Choose one source')
if (opt.report && resolve(opt.report).startsWith(resolve('.') + '/'))
  throw Error('Reports must stay outside repository')
const duration = Number(opt.duration)
const hidden = opt['hidden-captions']
if (
  hidden &&
  (process.env.CI ||
    process.env.TINGYI_REAL_TEST !== 'yes' ||
    opt.mode !== 'live' ||
    !opt.state ||
    !opt.report ||
    !opt.audio ||
    opt.physical ||
    opt.repeat !== '1' ||
    opt.switch ||
    opt.offline ||
    opt['switch-ui'] ||
    duration > 45)
)
  throw Error('Hidden caption testing requires one short supervised file run')
if (
  opt.cycles &&
  (process.env.CI ||
    process.env.TINGYI_REAL_TEST !== 'yes' ||
    !process.env.TINGYI_PRIVATE_DIR ||
    opt.mode !== 'live' ||
    !opt.state ||
    !opt.report ||
    !opt.audio ||
    opt.physical ||
    opt.auto ||
    opt.switch ||
    opt.offline ||
    opt.repeat !== '10' ||
    duration !== 60)
)
  throw Error('Cycles require ten authorized one-minute file runs with a private supervisor')
const cycleAgents = new Set()
let pendingUsageMs = 0
async function confirmCycle(trial) {
  const id = await page.evaluate(() => sessionStorage.getItem('tyLast'))
  assert.ok(/^[a-f0-9]{32}$/.test(id))
  const run = JSON.parse(await readFile(resolve(opt.state, id + '.json'), 'utf8'))
  assert.ok(run.id === id && run.agentId && run.phase === 'stopped' && run.proof === 'Status query: STOPPED')
  assert.ok(run.confirmed && run.requested && run.submitted)
  const key = 'agent-' + createHash('sha256').update(run.agentId).digest('hex').slice(0, 24)
  assert.ok(!cycleAgents.has(key))
  cycleAgents.add(key)
  const exact = run.started && run.stopped > run.started
  if (exact) {
    execFileSync('scripts/usage.sh', [
      '--record',
      key,
      new Date(run.started).toISOString(),
      new Date(run.stopped).toISOString(),
    ])
  } else {
    // A terminal observation can precede final billing timestamps. Carry the entire
    // submit-to-confirm interval in projections until a read-only supervisor audit.
    pendingUsageMs += run.confirmed - run.submitted
    console.warn('Confirmed stop. Reconcile pending billing timestamps after this series.')
  }
  trial.cycle = {
    index: cycleAgents.size,
    billedMs: exact ? run.stopped - run.started : null,
    pendingUsageMs,
    stopMs: run.confirmed - run.requested,
    proof: run.proof,
  }
  assert.ok(trial.cycle.stopMs >= 0 && trial.cycle.stopMs <= 30000)
  assert.ok(trial.allTracksEnded && trial.samples.length === 60)
  assert.ok(trial.saved.length && trial.saved.some((row) => row.paired && row.display))
}
const switchUI = opt['switch-ui']
if (
  switchUI &&
  (process.env.CI ||
    process.env.TINGYI_REAL_TEST !== 'yes' ||
    opt.mode !== 'live' ||
    !opt.state ||
    !opt.audio ||
    !opt.report ||
    opt.physical ||
    opt.switch ||
    opt.offline ||
    opt.auto ||
    opt.repeat !== '1' ||
    duration < 3 ||
    (opt.source && opt.source !== 'en-US') ||
    (opt.target && opt.target !== 'zh-CN'))
)
  throw Error('Switching requires one authorized supervised English to Chinese file run')
const soundReady = () => {
  // Only read the existing system route. Never change a device, mute or volume setting.
  const volume = execFileSync('/usr/bin/osascript', ['-e', 'get volume settings'], { encoding: 'utf8' })
  const audio = execFileSync('/usr/sbin/system_profiler', ['SPAudioDataType'], { encoding: 'utf8' })
  const devices = audio.split(/^        (?=\S)/m)
  const route = {
    input: devices.some((d) => /^MacBook/.test(d) && /Default Input Device: Yes/.test(d)),
    output: devices.some((d) => /^MacBook/.test(d) && /Default Output Device: Yes/.test(d)),
    unmuted: /output muted:false/.test(volume) && /output volume:[1-9]/.test(volume),
  }
  if (!route.input || !route.output || !route.unmuted)
    throw Error('Built-in audio route unavailable or muted')
  return route
}
const route = opt.speaker ? soundReady() : undefined
const longRun = opt.scenario === 'english-10' ? 600 : opt.scenario === 'continuous-60' ? 3600 : 0
if (
  !Number.isInteger(duration) ||
  duration <= 0 ||
  (!longRun && duration > 500) ||
  (longRun &&
    (duration !== longRun ||
      opt.mode !== 'live' ||
      !opt.audio ||
      opt.repeat !== '1' ||
      opt.physical ||
      opt.auto))
)
  throw Error('Invalid test length or scenario')
const args = ['--no-first-run', '--disable-background-timer-throttling']
if (!opt.physical) {
  args.push('--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream')
  if (opt.audio) args.push('--use-file-for-fake-audio-capture=' + resolve(opt.audio) + '%noloop')
}
const browser = await chromium.launch({ channel: 'chrome', headless: !opt.headed, args })
const result = {
  browser: browser.version(),
  mode: opt.mode,
  physical: !!opt.physical,
  route,
  file: !!opt.audio,
  auto: !!opt.auto,
  time: new Date().toISOString(),
  runs: [],
  errors: [],
}
const ctx = await browser.newContext({
  permissions: ['microphone'],
  viewport: { width: 1280, height: 855 },
})
if (opt.state)
  await ctx.addCookies([
    {
      name: 'ty',
      url: opt.url,
      httpOnly: true,
      sameSite: 'Strict',
      value: await readFile(resolve(opt.state, 'local-session'), 'utf8'),
    },
  ])
const page = await ctx.newPage()
if (opt.switch) {
  if (opt.physical) throw Error('Disconnect injection only applies to test devices')
  await page.addInitScript(() => {
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (options) => {
      const stream = await get(options)
      window.__testInput = stream.getAudioTracks()[0]
      return stream
    }
  })
}
if (opt.physical || opt.cycles) {
  // Observe the real tracks returned by Chrome; keep only boolean metadata in the report.
  await page.addInitScript(() => {
    const media = navigator.mediaDevices
    const capture = media.getUserMedia.bind(media)
    window.observedTracks = []
    media.getUserMedia = async (constraints) => {
      const stream = await capture(constraints)
      window.observedTracks.push(...stream.getAudioTracks())
      return stream
    }
  })
}
page.setDefaultTimeout(11000)
const stat = (key) => page.locator('[data-stat="' + key + '"]')
const shot = () =>
  page.evaluate(() => ({
    phase: document.querySelector('.status')?.textContent,
    signal: document.querySelector('.meter b')?.textContent,
    alert: document.querySelector('aside')?.textContent,
    metrics: Object.fromEntries(
      Array.from(document.querySelectorAll('[data-stat]'))
        .filter((x) => !['channel', 'uid', 'agent'].includes(x.dataset.stat))
        .map((x) => [x.dataset.stat, x.textContent]),
    ),
    time: Date.now(),
    visible: document.querySelectorAll('article').length,
  }))
const button = (name) => page.getByRole('button', { name, exact: true })
const end = () => page.locator('button.stop')
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
const textFile = opt.timeline || opt.transcript
const timeline = textFile ? JSON.parse(await readFile(textFile, 'utf8')) : []
const reference = Array.isArray(timeline) ? timeline : timeline.timeline
const inspect = () =>
  page.evaluate(async (reference) => {
    const id = sessionStorage.getItem('tyLast')
    const db = await new Promise((res, rej) => {
      const req = indexedDB.open('tingyi-checks')
      req.onsuccess = () => res(req.result)
      req.onerror = rej
    })
    const saved = await new Promise((res, rej) => {
      const req = db.transaction('captions').objectStore('captions').index('run').getAll(id)
      req.onsuccess = () => res(req.result)
      req.onerror = rej
    })
    db.close()
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
    const compare = (a, b) => {
      if (!a || !b) return 0
      let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
      for (let i = 1; i <= a.length; i++) {
        const line = [i]
        for (let j = 1; j <= b.length; j++)
          line[j] = Math.min(prev[j] + 1, line[j - 1] + 1, prev[j - 1] + Number(a[i - 1] !== b[j - 1]))
        prev = line
      }
      return Math.round(100 * (1 - prev[b.length] / Math.max(a.length, b.length)))
    }
    return saved
      .sort((a, b) => a.order - b.order)
      .map((r) => {
        const matches = (side) => {
          const els = document.querySelectorAll(
            'article p[data-row="' + r.order + '"][data-segment="' + (r.segment ?? 0) + '"][data-side="' + side + '"]',
          )
          return !!r[side]?.final && els.length === 1 && els[0].textContent === r[side].text
        }
        const scores = reference.map((x) => compare(norm(r.original?.text || ''), norm(x.words)))
        return {
          order: r.order,
          paired: !!(r.original?.final && r.translation?.final),
          display: matches('original') && matches('translation'),
          conflict: !!r.conflict,
          sourceAt: r.original?.received,
          targetAt: r.translation?.received,
          sourceStart: r.original?.start,
          sourceDuration: r.original?.duration,
          score: scores.length ? Math.max(...scores) : undefined,
          index: scores.length ? scores.indexOf(Math.max(...scores)) : undefined,
        }
      })
  }, reference)
async function observeFrames(trial, done) {
  trial.frames = []
  const seen = new Set()
  while (!done()) {
    const rows = await page.evaluate(() =>
      Array.from(document.querySelectorAll('article [data-side=translation][data-final=true]'))
        .filter((el) => {
          const a = el.getClientRects()[0],
            b = el.closest('.reader').getBoundingClientRect()
          return (
            a && a.top >= b.top &&
            el.getBoundingClientRect().bottom <= b.bottom &&
            el.contains(document.elementFromPoint(a.left + 4, a.top + 4))
          )
        })
        .map((el) => Number(el.dataset.row)),
    )
    const fresh = rows.filter((x) => !seen.has(x))
    if (fresh.length) {
      const before = Date.now()
      await page.screenshot({ animations: 'disabled' })
      for (const row of fresh) {
        seen.add(row)
        trial.frames.push({ row, before, observed: Date.now() })
      }
    }
    await pause(100)
  }
}
let child
let restore
let hiddenDeadline
let unexpected = false
let disabled = false
page.on('pageerror', (e) => result.errors.push(e.name))
page.on('request', (r) => {
  if (opt.mode === 'mic' && !r.url().startsWith(opt.url + '/') && r.url().startsWith('http'))
    unexpected = true
})
try {
  await page.goto(opt.url, { waitUntil: 'networkidle' })
  await page.bringToFront()
  if (opt.physical) {
    await page.waitForFunction(() => !document.querySelector('footer .primary')?.disabled, null, {
      timeout: 10000,
    })
  }
  if (opt.screenshot) await page.screenshot({ path: opt.screenshot })
  if (opt.mode === 'mic' && !opt.physical) {
    await page.locator('.rail').getByRole('button', { name: 'Settings' }).click()
    await button('Check SDKs').click()
    await page.waitForFunction(() => document.querySelector('[data-stat=sdk],aside') !== null)
    result.sdk = await stat('sdk')
      .textContent({ timeout: 2000 })
      .catch(() => 'Failed')
    await page.keyboard.press('Escape')
    unexpected = false
  }
  if (opt.mode === 'link') await page.locator('.rail').getByRole('button', { name: 'Settings' }).click()
  if (opt.auto || opt.source)
    await chooseLanguage(page, 'Source language', opt.auto ? 'auto' : opt.source)
  if (opt.target) await chooseLanguage(page, 'Target language', opt.target)
  if (opt.mode === 'live') await page.getByLabel('Original', { exact: true }).check()
  const continuity = switchUI ? await watchTranslation(page, { live: true }) : null
  for (let i = 0; i < Number(opt.repeat); i++) {
    const trial = { start: Date.now(), samples: [] }
    if (continuity) trial.interfaceChanges = continuity.observations
    result.runs.push(trial)
    if (opt.physical) {
      const input = page.locator('footer select').first()
      const builtIn = await input
        .locator('option')
        .evaluateAll(
          (nodes) =>
            nodes.find(
              (n) => /MacBook/i.test(n.label) && n.value !== 'default' && n.value !== 'communications',
            )?.value,
        )
      if (builtIn) await input.selectOption(builtIn)
      else if (!route?.input) throw Error('No built-in microphone visible')
    }
    const start = button(
      { mic: 'Test microphone', link: 'Check RTC + RTM', live: 'Start Translation' }[opt.mode],
    )
    if (!(await start.isEnabled())) {
      disabled = true
      break
    }
    if (opt.physical)
      console.log('Physical input candidates:', (await page.locator('footer select option').count()) - 1)
    if (opt.cycles) {
      const projected = (1.5 + pendingUsageMs / 60000).toFixed(4)
      execFileSync('scripts/usage.sh', ['--projected', projected], { stdio: 'inherit' })
      execFileSync('scripts/agent-reaper', [], { stdio: 'inherit' })
    }
    await start.click()
    if (hidden) {
      hiddenDeadline = setTimeout(() => {
        trial.deadline = true
        void end().click({ timeout: 3000 }).catch(() => {})
      }, 65000)
    }
    await page.waitForFunction(
      () =>
        document
          .querySelector('.status')
          ?.textContent?.match(
            /Testing microphone|RTC and RTM check|Translating|Listening|Check remote/,
          ) ||
        (document.querySelector('aside') && !document.querySelector('button.stop')),
      null,
      { timeout: 55000 },
    )
    trial.initial = await shot()
    if (hidden) {
      await page.getByLabel('Original', { exact: true }).uncheck()
      await page.getByLabel('Translation', { exact: true }).uncheck()
      await button('Show translation').waitFor()
      trial.hideAt = Date.now()
      trial.hiddenBefore = await inspect()
    }
    const options = page.locator('footer select').first().locator('option')
    trial.inputs = (await options.count()) - 1
    if (opt.physical) {
      trial.trackInfo = await page.evaluate(() =>
        window.observedTracks.map((t) => ({
          mac: /MacBook/i.test(t.label),
          live: t.readyState === 'live',
          muted: t.muted,
          rate: t.getSettings().sampleRate,
          selected: t.getSettings().deviceId === document.querySelector('footer select').value,
        })),
      )
      trial.builtIn = await page.evaluate(() =>
        window.observedTracks.some(
          (t) =>
            /MacBook/i.test(t.label) &&
            t.readyState === 'live' &&
            t.getSettings().deviceId === document.querySelector('footer select').value,
        ),
      )
      if (!trial.builtIn) throw Error('Physical input not confirmed')
    }
    if (
      (opt.speaker && trial.initial.phase === 'Testing microphone') ||
      (opt.speaker && ['Listening', 'Translating'].includes(trial.initial.phase))
    ) {
      child = spawn('/usr/bin/afplay', ['-t', String(duration), resolve(opt.speaker)], {
        stdio: 'ignore',
      })
      trial.speaker = Date.now()
      child.on('exit', (code, signal) => {
        trial.playback = { code, signal, elapsed: Date.now() - trial.speaker }
      })
    }
    if (!opt.physical && opt.mode === 'mic' && i === 0 && trial.inputs > 0 && (await end().count())) {
      await page.locator('footer select').first().selectOption({ index: 0 })
      await pause(700)
    }
    let done = false
    const frames = opt.timeline
      ? observeFrames(trial, () => done).catch(() => {
          trial.frameError = true
        })
      : Promise.resolve()
    if (longRun) {
      await page.waitForFunction(
        () => Number(document.querySelector('[data-stat=firstSoundAt]')?.textContent) > 0,
        null,
        { timeout: 16000 },
      )
      trial.audioStarted = Number(await stat('firstSoundAt').textContent())
      if (trial.audioStarted < trial.initial.time - 250) throw new Error('Audio started before ready')
    }
    const fault = opt.mode === 'live' && (opt.offline || opt.switch)
    let beforeFault
    if (fault) {
      await page.waitForFunction(
        () => document.querySelector('article [data-side=translation][data-final=true]') !== null,
        null,
        { timeout: 24000 },
      )
    }
    const runStart = performance.now()
    for (let j = 0; j < duration; j++) {
      if (!(await end().count())) break
      if (continuity && j === Math.floor(duration / 3)) await continuity.change('en-US', 'zh-CN')
      if (continuity && j === Math.floor((2 * duration) / 3)) await continuity.change('zh-CN', 'en-US')
      if (fault && ((opt.offline && j === 4) || (opt.switch && j === 7))) {
        beforeFault = await page.evaluateHandle(() => {
          const task = sessionStorage.getItem('tyLast')
          const collect = () => {
            const rows = new Map()
            for (const p of document.querySelectorAll('article p[data-final=true]')) {
              const { segment, row } = p.dataset
              rows.set([segment, row, p.dataset.side].join('/'), p.textContent)
            }
            return rows
          }
          const prior = collect()
          return () => {
            const current = collect()
            return {
              count: prior.size,
              retained: [...prior].every(([key, text]) => current.get(key) === text),
              sameTask: !!task && sessionStorage.getItem('tyLast') === task,
            }
          }
        })
      }
      if (opt.offline && j === 4) {
        trial.lost = Date.now()
        await ctx.setOffline(true)
        restore = setTimeout(async () => {
          await ctx.setOffline(false).catch(() => {})
          trial.restored = Date.now()
        }, 30000)
      }
      if (opt.switch && j === 7) {
        trial.changed = Date.now()
        await page.evaluate(() => {
          window.__testInput.stop()
          window.__testInput.dispatchEvent(new Event('ended'))
        })
        await pause(550)
        const alarm = await shot()
        trial.inputAlarm = alarm.alert
        trial.inputAlarmMs = alarm.time - trial.changed
        const old = await page.locator('footer select').first().inputValue()
        const alternate = await options.evaluateAll(
          (list, old) => list.find((el) => el.value && el.value !== old)?.value,
          old,
        )
        await page.locator('footer select').first().selectOption(alternate || { index: 0 })
        await page.waitForFunction(() => Number(document.querySelector('[data-stat=switches]')?.textContent) > 0)
        trial.inputRestored = Date.now()
        trial.changedDevice = await page.evaluate(
          (old) => window.__testInput.getSettings().deviceId !== old,
          old,
        )
      }
      await pause(Math.max(0, runStart + (j + 1) * 1000 - performance.now()))
      trial.samples.push(await shot())
      if (opt.physical && ((j + 1) % 30 === 0 || j === 4)) {
        const { metrics: m, phase, alert } = trial.samples.at(-1)
        console.log(
          JSON.stringify({
            seconds: j + 1,
            phase,
            alert,
            frames: m.windows,
            nonzero: m.nonzero,
            rms: m.rms,
            bytes: m.bytes,
            bps: m.bps,
            original: m.original,
            translation: m.translation,
            committed: m.commits,
          }),
        )
      }
    }
    clearTimeout(restore)
    done = true
    await frames
    if (continuity) await continuity.finish()
    if (beforeFault) trial.continuity = await beforeFault.evaluate((verify) => verify())
    if (hidden) {
      trial.hiddenAfter = await inspect()
      assert.ok(trial.hiddenAfter.length > trial.hiddenBefore.length)
      assert.ok(trial.samples.every((s) => s.visible === 0))
      await button('Show translation').click()
      await page.getByLabel('Original', { exact: true }).check()
      trial.shown = await inspect()
    }
    child?.kill()
    child = undefined
    await ctx.setOffline(false)
    trial.stop = Date.now()
    if (
      await end()
        .isEnabled({ timeout: 350 })
        .catch(() => false)
    )
      await end().click()
    await end().waitFor({ state: 'detached', timeout: 44000 })
    trial.after = await shot()
    clearTimeout(hiddenDeadline)
    if (continuity) await continuity.checkStopped()
    if (opt.physical || opt.cycles)
      trial.allTracksEnded = await page.evaluate(
        () =>
          window.observedTracks.length > 0 &&
          window.observedTracks.every((t) => t.readyState === 'ended'),
      )
    if (opt.mode === 'live') {
      trial.saved = await inspect()
      if (opt.cycles) await confirmCycle(trial)
      if (i === Number(opt.repeat) - 1) {
        await page.reload({ waitUntil: 'networkidle' })
        await page.getByLabel('Original', { exact: true }).check()
        await pause(350)
        trial.reloaded = await inspect()
      }
    }
    trial.closed = Date.now()
    trial.released = await page.evaluate(() =>
      navigator.mediaDevices
        .enumerateDevices()
        .then((d) => d.filter((x) => x.kind === 'audioinput').length),
    )
    const last = trial.samples.at(-1)
    const compact = {
      phase: trial.initial.phase,
      alert: trial.initial.alert,
      last: last?.signal,
      inputs: trial.inputs,
      windows: trial.after.metrics.windows,
      nonzero: trial.after.metrics.nonzero,
      peak: trial.after.metrics.peak,
      rtc: last?.metrics.RTC,
      rtm: last?.metrics.RTM,
      bytes: last?.metrics.bytes,
      packets: last?.metrics.packets,
      original: last?.metrics.original,
      translation: last?.metrics.translation,
      invalid: last?.metrics.invalid,
      filtered: last?.metrics.filtered,
      final: trial.after.phase,
      problem: trial.after.alert,
      proof: trial.after.metrics.stopProof,
    }
    console.log(JSON.stringify(compact))
    if (opt.cycles) await writeFile(opt.report, JSON.stringify(result, null, 2), { mode: 0o600 })
    const leadSilence =
      opt.cycles &&
      trial.initial.alert?.startsWith('No input samples.') &&
      trial.samples.some((sample) => !sample.alert && Number(sample.metrics.nonzero) > 0)
    if (!last || trial.after.alert || (trial.initial.alert && !leadSilence) || trial.after.phase !== 'Microphone off') break
  }
  result.externalDuringMic = opt.mode === 'mic' && unexpected
  result.disabled = disabled
  assert.ok(!disabled && result.runs.length === Number(opt.repeat))
  for (const trial of result.runs) {
    assert.ok(trial.samples.length > 0 && Number(trial.after.metrics.nonzero) > 0)
    assert.ok(!trial.after.alert && trial.after.phase === 'Microphone off')
    if (opt.physical) assert.ok(trial.builtIn && trial.allTracksEnded)
    if (opt.speaker && opt.mode === 'live') {
      assert.ok(trial.playback?.code === 0 && trial.playback.elapsed >= 180000)
      assert.ok(
        trial.saved.some((r) => r.paired) && trial.saved.filter((r) => r.paired).every((r) => r.display),
      )
      assert.deepEqual(trial.reloaded, trial.saved)
    }
    if (opt.mode !== 'mic')
      assert.ok(
        trial.samples.some((x) => Number(x.metrics.bytes) > 0 && x.metrics.subscription === 'Active'),
      )
    if (opt.mode === 'live') {
      assert.ok(trial.after.metrics.remote === 'stopped')
      if (hidden) {
        assert.ok(!trial.deadline && trial.hiddenAfter.every((r) => r.paired && !r.display))
        assert.deepEqual(trial.hiddenAfter.map((r) => ({ ...r, display: true })), trial.shown)
        assert.deepEqual(trial.shown, trial.saved)
        assert.deepEqual(trial.reloaded, trial.saved)
        assert.ok(trial.saved.every((row) => row.paired && row.display && !row.conflict))
        assert.equal(trial.after.metrics.unsaved, '0')
      }
      if (switchUI) {
        assert.equal(trial.interfaceChanges.length, 6)
        assert.equal(trial.after.metrics.stopProof, 'Status query: STOPPED')
        const stopMs = Number(trial.after.metrics.stopMs)
        assert.ok(stopMs >= 0 && stopMs <= 30000)
        assert.equal(trial.saved.length, trial.interfaceChanges.at(-1).pairs)
        assert.ok(trial.saved.every((row) => row.paired && row.display && !row.conflict))
        assert.deepEqual(trial.reloaded, trial.saved)
      }
      if (!opt.auto)
        assert.ok(
          trial.samples.some((x) => Number(x.metrics.original) > 0 && Number(x.metrics.translation) > 0),
        )
      if (opt.timeline) {
        assert.ok(trial.saved.length && trial.saved.every((x) => x.paired && x.display && !x.conflict))
        assert.ok(
          !trial.frameError &&
            trial.saved.every((x) =>
              trial.frames.some((frame) => frame.row === x.order && frame.observed >= x.targetAt),
            ),
        )
        assert.ok(reference.every((_, i) => trial.saved.some((x) => x.index === i)))
        if (trial.reloaded) assert.deepEqual(trial.saved, trial.reloaded)
      }
      if (opt.offline || opt.switch) {
        const kept = trial.continuity
        assert.ok(kept.count > 0 && kept.sameTask && kept.retained)
        if (trial === result.runs.at(-1)) assert.deepEqual(trial.reloaded, trial.saved)
        const restored = opt.offline ? trial.restored : trial.inputRestored
        // A pending translation from the old track can arrive during the new input's silent lead.
        const input = trial.samples.find((s) => s.time >= restored && Number(s.metrics.nonzero) > 0)
        assert.ok(input)
        const next = trial.saved.find((r) => r.paired && r.sourceAt >= input.time && r.targetAt >= input.time)
        assert.ok(next && next.targetAt - restored <= 15000)
      }
      if (opt.offline) {
        const last = trial.samples.filter((x) => x.time < trial.restored).at(-1)
        assert.ok(
          trial.samples.some((x) => x.time >= trial.lost && x.time - trial.lost <= 5000 && /offline|connection lost/i.test(x.alert)),
        )
        assert.ok(
          trial.samples.some(
            (x) =>
              x.time >= trial.restored &&
              x.time - trial.restored <= 15000 &&
              Number(x.metrics.messages) > Number(last.metrics.messages),
          ),
        )
      }
      if (opt.switch) {
        assert.ok(trial.inputAlarmMs <= 5000 && /input|device|track/i.test(trial.inputAlarm))
        assert.ok(Number(trial.after.metrics.switches) > 0 && trial.inputAlarm && trial.changedDevice)
        const before = trial.samples.filter((s) => s.time < trial.changed).at(-1)
        assert.ok(
          trial.samples.some(
            (x) =>
              x.time > trial.inputRestored &&
              Number(x.metrics.translation) > Number(before.metrics.translation),
          ),
        )
      }
    }
  }
  assert.ok(!result.externalDuringMic)
  result.complete = true
} catch (e) {
  if (opt.physical)
    console.log(
      await page
        .evaluate(() => ({
          phase: document.querySelector('.status')?.textContent,
          visibility: document.visibilityState,
          busy: document.querySelector('footer .primary')?.disabled,
            tracks: window.observedTracks?.length,
        }))
        .catch(() => ({})),
    )
  if (
    opt.physical &&
    ['No built-in microphone visible', 'Physical input not confirmed'].includes(e.message)
  )
    console.log(e.message)
  console.log('Check incomplete', e.name, (await shot().catch(() => ({}))).alert ?? '')
  process.exitCode = 1
} finally {
  clearTimeout(hiddenDeadline)
  clearTimeout(restore)
  child?.kill()
  await ctx.setOffline(false).catch(() => {})
  if (
    await end()
      .isEnabled({ timeout: 500 })
      .catch(() => false)
  ) {
    await end()
      .click()
      .catch(() => {})
    await end()
      .waitFor({ state: 'detached', timeout: 44000 })
      .catch(() => {})
  }
  await browser.close()
  if (opt.report) await writeFile(opt.report, JSON.stringify(result, null, 2), { mode: 0o600 })
}
