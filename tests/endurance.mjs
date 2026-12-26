// Isolated Chrome, public speech file and independently supervised live control only.
import { chromium } from 'playwright-core'
import { readFile, writeFile, appendFile, lstat } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'

const [port, state, prefix, output] = process.argv.slice(2)
if (process.env.TINGYI_REAL_TEST !== 'yes' || process.env.CI || !output || !/^\d{4,5}$/.test(port))
  throw Error('Explicit local authorization required')
if (resolve(output).startsWith(resolve('.') + '/') || (await lstat(dirname(output))).mode & 0o077)
  throw Error('Private reports directory required')
const plan = JSON.parse(await readFile(prefix + '.json', 'utf8'))
const duration = plan.seconds
if (![600, 3600].includes(duration) || plan.repeats * 600 !== duration || !plan.timeline?.length)
  throw Error('Unrecognized reference timing')
const digest = async (file) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex')
assert.equal(await digest(prefix + '.wav'), plan.sha256)
const url = 'http://127.0.0.1:' + port
const opt = { mode: 0o600 }
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: [
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--renderer-process-limit=1',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--use-file-for-fake-audio-capture=' + resolve(prefix + '.wav') + '%noloop',
  ],
})
const ctx = await browser.newContext({
  permissions: ['microphone'],
  viewport: { width: 1440, height: 1050 },
})
await ctx.addCookies([
  {
    name: 'ty',
    url,
    httpOnly: true,
    sameSite: 'Strict',
    value: await readFile(resolve(state, 'local-session'), 'utf8'),
  },
])
const page = await ctx.newPage()
const cdp = await ctx.newCDPSession(page)
const bc = await browser.newBrowserCDPSession()
const results = {
  started: Date.now(),
  browser: browser.version(),
  html: await digest('dist/index.html'),
  audio: plan.sha256,
  duration,
  lead: plan.lead,
  samples: [],
  frames: [],
  memory: [],
  errors: [],
  firstClip: plan.timeline[0].startMs,
}
let id,
  closing = false,
  observer
const mark = (s) => console.log(JSON.stringify({ time: new Date().toISOString(), ...s }))
const control = async (op) => {
  const response = await ctx.request.post(url + '/api/' + op, {
    headers: { Origin: url, 'X-TingYi': '1' },
    data: { id },
    timeout: 18000,
  })
  if (!response.ok()) throw Error('Supervisor HTTP ' + response.status())
  return response.json()
}
const button = (name) => page.getByRole('button', { name, exact: true })
page.on('pageerror', (e) => results.errors.push({ name: e.name, time: Date.now() }))
const snapshot = () =>
  page.evaluate(() => ({
    time: Date.now(),
    phase: document.querySelector('.status')?.textContent,
    alert: document.querySelector('aside')?.textContent,
    stats: Object.fromEntries(
      [...document.querySelectorAll('[data-stat]')]
        .filter((x) => !['uid', 'agent', 'channel'].includes(x.dataset.stat))
        .map((x) => [x.dataset.stat, x.textContent]),
    ),
  }))
async function memory() {
  const { processInfo } = await bc.send('SystemInfo.getProcessInfo')
  const renderers = processInfo.filter((p) => p.type === 'renderer')
  const pid = renderers.map((p) => p.id)
  const rss = execFileSync('ps', ['-o', 'rss=', '-p', pid.join(',')], { encoding: 'utf8' })
    .trim()
    .split(/\s+/)
    .reduce((sum, x) => sum + Number(x) * 1024, 0)
  const { metrics } = await cdp.send('Performance.getMetrics')
  const extra = Object.fromEntries(
    metrics
      .filter((x) =>
        ['JSHeapUsedSize', 'JSHeapTotalSize', 'Nodes', 'Documents', 'TaskDuration'].includes(x.name),
      )
      .map((x) => [x.name, x.value]),
  )
  results.memory.push({
    time: Date.now(),
    pid,
    rss,
    cpu: renderers.reduce((s, p) => s + p.cpuTime, 0),
    ...extra,
  })
}
async function observe() {
  const seen = new Set()
  while (!closing) {
    const rows = await page.evaluate(() => {
      const visible = []
      const panel = document.querySelector('.reader')
      if (!panel) return visible
      const box = panel.getBoundingClientRect()
      for (const el of window.newFinals) {
        if (!el.isConnected) {
          window.newFinals.delete(el)
          continue
        }
        const r = el.getClientRects()[0]
        if (
          r && r.top >= box.top &&
          el.getBoundingClientRect().bottom <= box.bottom &&
          r.height > 0 &&
          el.contains(document.elementFromPoint(r.left + 5, r.top + 5))
        ) {
          visible.push({ order: Number(el.dataset.row), visibleAt: Date.now() })
          window.newFinals.delete(el)
        }
      }
      return visible
    })
    const fresh = rows.filter((x) => !seen.has(x.order))
    if (fresh.length) {
      await page.screenshot({ animations: 'disabled', type: 'jpeg', quality: 40, timeout: 5000 })
      const stamp = Date.now()
      for (const x of fresh) {
        seen.add(x.order)
        results.frames.push({ ...x, observed: stamp })
      }
    }
    await wait(85)
  }
}
const inspect = async () =>
  page.evaluate(
    async ({ clips, start, lead }) => {
      const db = await new Promise((res, rej) => {
        const q = indexedDB.open('tingyi-checks')
        q.onsuccess = () => res(q.result)
        q.onerror = rej
      })
      const run = sessionStorage.getItem('tyLast')
      const items = await new Promise((res, rej) => {
        const q = db.transaction('captions').objectStore('captions').index('run').getAll(run)
        q.onsuccess = () => res(q.result)
        q.onerror = rej
      })
      db.close()
      const rows = [...document.querySelectorAll('article')]
      const visible = new Map(rows.map((x, i) => [Number(x.dataset.row), { x, i }]))
      const normalize = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
      const grams = (s) => {
        const g = new Map()
        for (let i = 0; i < s.length - 2; i++) {
          const t = s.slice(i, i + 3)
          g.set(t, (g.get(t) || 0) + 1)
        }
        return g
      }
      const compare = (a, b) => {
        let hits = 0
        for (const [token, n] of a) hits += Math.min(n, b.get(token) || 0)
        return hits
      }
      const source = clips.map((c) => ({ ...c, tokens: grams(normalize(c.words)) }))
      return items
        .sort((a, b) => a.order - b.order)
        .map((r) => {
          const { x, i } = visible.get(r.order) || {}
          const display = ['original', 'translation'].every(
            (side) =>
              r[side]?.final &&
              x?.querySelector('[data-side=' + side + ']')?.textContent === r[side].text,
          )
          const value = normalize(r.original?.text || '')
          const sequence = grams(value)
          const arrival = r.original?.received ?? r.translation?.received
          const offset = arrival - start
          const candidates = source.filter((c) => offset >= c.startMs - 500 && offset <= c.endMs + 14000)
          const matches = candidates
            .map((c) => ({ i: c.index, hits: compare(sequence, c.tokens) }))
            .sort((a, b) => b.hits - a.hits)
          return {
            order: r.order,
            i,
            paired: !!(r.original?.final && r.translation?.final),
            display: !!display,
            conflict: !!r.conflict,
            start: r.original?.start,
            duration: r.original?.duration,
            original: r.original?.received,
            translation: r.translation?.received,
            length: value.length,
            matches: matches.slice(0, 3),
          }
        })
    },
    {
      clips: Array.from({ length: plan.repeats }, (_, i) =>
        plan.timeline.map((c, j) => ({
          ...c,
          index: i * plan.timeline.length + j,
          startMs: c.startMs + 600000 * i,
          endMs: c.endMs + 600000 * i,
        })),
      ).flat(),
      start: results.start,
      lead: plan.lead,
    },
  )

try {
  await writeFile(output, JSON.stringify(results), { ...opt, flag: 'wx' })
  await cdp.send('Performance.enable')
  await page.addInitScript(() => {
    window.newFinals = new Set()
    new MutationObserver((records) => {
      for (const r of records)
        for (const node of [r.target, ...r.addedNodes]) {
          if (node.nodeType !== 1) continue
          const sel = '[data-side="translation"][data-final="true"]'
          if (node.matches(sel)) window.newFinals.add(node)
          if (
            node.tagName === 'ARTICLE' || node.classList.contains('joined') ||
            (node.tagName === 'DIV' && node.classList.contains('lines') && r.addedNodes.length === 0)
          )
            for (const el of node.querySelectorAll(sel)) window.newFinals.add(el)
        }
    }).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-final'],
    })
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (opts) => {
      const stream = await get(opts)
      const t = stream.getAudioTracks()[0]
      if (!/fake/i.test(t.label)) {
        t.stop()
        throw Error('Expected simulated input')
      }
      window.track = t
      window.energy = []
      window.capture = Date.now()
      const reader = new MediaStreamTrackProcessor({ track: t }).readable.getReader()
      void (async () => {
        let data = new Float32Array(0)
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          try {
            if (data.length !== value.numberOfFrames) data = new Float32Array(value.numberOfFrames)
            value.copyTo(data, { planeIndex: 0, format: 'f32-planar' })
            let sum = 0
            for (const x of data) sum += x * x
            const rms = Math.round(Math.sqrt(sum / data.length) * 32768)
            window.energy.push([Date.now(), value.timestamp, rms])
            if (!window.onset && rms >= 125) window.onset = Date.now()
          } finally {
            value.close()
          }
        }
      })().catch(() => {})
      return stream
    }
  })
  await page.goto(url, { waitUntil: 'networkidle' })
  await page.getByLabel('Original', { exact: true }).check()
  await memory()
  await button('Start Translation').click()
  await page.waitForFunction(() => sessionStorage.getItem('tyLast'), null, { timeout: 15000 })
  id = await page.evaluate(() => sessionStorage.getItem('tyLast'))
  await page.waitForFunction(
    () =>
      document.querySelector('[data-stat=remote]')?.textContent === 'running' ||
      document.querySelector('.status').textContent === 'Microphone off',
    null,
    { timeout: 30000 },
  )
  results.ready = await snapshot()
  assert.equal(results.ready.stats.remote, 'running')
  const remote = await control('status')
  assert.equal(remote.testWindow, duration === 600 ? 'english-10' : 'continuous-60')
  results.agentId = remote.agentId
  results.submitted = remote.submitted
  observer = observe().catch((e) => {
    results.errors.push({ time: Date.now(), name: 'frame-' + e.name })
  })
  await page.waitForFunction(() => window.onset > 0, null, { timeout: 24000 })
  const timing = await page.evaluate(() => ({ capture: window.capture, onset: window.onset }))
  results.start = timing.onset - plan.timeline[0].startMs
  results.origin = timing
  assert.ok(results.start >= results.ready.time - 100)
  assert.ok(results.start - remote.submitted < 22000)
  results.initial = await snapshot()
  await memory()
  mark({
    event: 'running',
    duration,
    ready: results.ready.stats.readyMs,
    lead: results.start - timing.capture,
    firstBytes: results.initial.stats.bytes,
    renderers: results.memory.at(-1).pid.length,
  })
  let lastCounter = 0
  for (let sec = 1; sec <= duration; sec++) {
    await wait(Math.max(0, results.start + sec * 1000 - Date.now()))
    const x = await snapshot()
    results.samples.push(x)
    if (x.stats.remote !== 'running' || x.phase === 'Microphone off') throw Error('Interrupted')
    if (sec % 30 === 0) {
      await memory()
      const chunk = await page.evaluate(() => window.energy.splice(0))
      await appendFile(output + '.energy', JSON.stringify(chunk) + '\n', opt)
      const m = results.memory.at(-1)
      mark({
        sec,
        phase: x.phase,
        translations: x.stats.translationFinal,
        frames: results.frames.length,
        rss: m.rss,
        heap: m.JSHeapUsedSize,
        renewals: x.stats.renewals,
        gaps: x.stats.gaps,
      })
      await appendFile(
        output + '.progress',
        JSON.stringify({ sec, sample: x, memory: m, frames: results.frames.slice(lastCounter) }) + '\n',
        opt,
      )
      lastCounter = results.frames.length
    }
  }
  await wait(3500)
  results.end = await snapshot()
  closing = true
  await observer
  results.stop = Date.now()
  await button('Stop Translation').click()
  results.micOff = await page.evaluate(() => window.track.readyState === 'ended')
  await page.waitForFunction(
    () => document.querySelector('.status').textContent === 'Microphone off',
    null,
    { timeout: 32000 },
  )
  results.after = await snapshot()
  results.saved = await inspect()
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForFunction(
    (n) => document.querySelectorAll('article').length >= n,
    results.saved.length,
    { timeout: 12000 },
  )
  results.reloaded = await inspect()
  results.same = JSON.stringify(results.saved) === JSON.stringify(results.reloaded)
  mark({
    completed: true,
    rows: results.saved.length,
    same: results.same,
    errors: results.errors.length,
    visible: results.frames.length,
  })
} catch (e) {
  process.exitCode = 1
  results.error = e.name
  results.partial = await snapshot().catch(() => undefined)
  mark({
    error: e.name,
    phase: results.partial?.phase,
    elapsed: results.start ? Date.now() - results.start : null,
  })
} finally {
  closing = true
  try {
    if (id) {
      let r = await control('stop')
      for (let i = 0; i < 18 && !['stopped', 'cancelled', 'rejected'].includes(r.phase); i++) {
        await wait(1400)
        r = await control('status')
      }
      results.proof = r.proof
      results.phase = r.phase
      mark({ phase: r.phase, proof: r.proof })
      if (r.phase !== 'stopped') process.exitCode = 1
    }
  } catch {
    results.cleanupUnconfirmed = true
    process.exitCode = 1
  }
  await browser.close()
  if (results.ready || id) await writeFile(output, JSON.stringify(results), opt)
}
