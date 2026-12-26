import { chromium } from 'playwright-core'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
const [state, wav, output] = process.argv.slice(2)
if (
  process.env.CI ||
  process.env.TINGYI_REAL_TEST !== 'yes' ||
  !output ||
  resolve(output).startsWith(resolve('.') + '/')
)
  throw Error('Local opt-in required')
const port = process.env.TINGYI_PORT || '4174'
if (!/^\d{4,5}$/.test(port)) throw Error('Invalid loopback port')
const url = 'http://127.0.0.1:' + port
const crash = process.env.TINGYI_CRASH_TEST === 'yes'
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--use-file-for-fake-audio-capture=' + resolve(wav),
  ],
})
const ctx = await browser.newContext({ permissions: ['microphone'] })
await ctx.addCookies([
  {
    url,
    name: 'ty',
    httpOnly: true,
    sameSite: 'Strict',
    value: await readFile(resolve(state, 'local-session'), 'utf8'),
  },
])
ctx.setDefaultTimeout(12000)
let p = await ctx.newPage()
const result = { start: Date.now(), ops: [], errors: [] }
ctx.on('request', (r) => {
  if (r.url().startsWith(url + '/api/')) result.ops.push(new URL(r.url()).pathname)
})
ctx.on('weberror', (e) => result.errors.push(e.error().name))
const ctrl = async (op, id) => {
  const r = await ctx.request.post(url + '/api/' + op, {
    headers: { Origin: url, 'X-TingYi': '1' },
    data: { id },
    timeout: 15000,
  })
  return r.json()
}
const status = () =>
  p.evaluate(() => ({
    time: Date.now(),
    label: document.querySelector('.status')?.textContent,
    rows: new Set(Array.from(document.querySelectorAll('article p[data-row]'),
      (part) => part.dataset.segment + '/' + part.dataset.row)).size,
    issue: document.querySelector('aside')?.textContent,
    messages: Number(document.querySelector('[data-stat=messages]')?.textContent || 0),
  }))
// The reader can present several turns in a single live paragraph.
const readPairs = (minimum) => {
  const rows = new Map()
  for (const part of document.querySelectorAll('article p[data-final=true]')) {
    const { segment, row, side } = part.dataset
    const key = segment + '/' + row
    if (!rows.has(key)) rows.set(key, [segment, row])
    rows.get(key)[side === 'original' ? 2 : 3] = part.textContent
  }
  const complete = [...rows.values()].filter((r) => r[2] && r[3])
  return minimum == null ? complete : complete.length > minimum
}
const pairs = () => p.evaluate(readPairs)
const captions = () =>
  p.waitForFunction(
    () => Number(document.querySelector('[data-stat=translationFinal]')?.textContent || 0) > 0,
    null,
    { timeout: 35000 },
  )
let id
let deadline
try {
  await p.goto(url, { waitUntil: 'networkidle' })
  if (crash) await p.getByLabel('Original', { exact: true }).check()
  await p.getByRole('button', { name: 'Start Translation' }).click()
  await p.waitForFunction(() => sessionStorage.getItem('tyLast'))
  id = await p.evaluate(() => sessionStorage.getItem('tyLast'))
  if (crash) {
    deadline = setTimeout(() => {
      result.deadline = true
      void ctrl('stop', id).catch(() => {})
    }, 75000)
  }
  await captions()
  if (crash)
    await p.waitForFunction(
      () =>
        Number(document.querySelector('[data-stat=translationFinal]')?.textContent) >= 2 &&
        document.querySelector('[data-stat=unsaved]')?.textContent === '0',
      null,
      { timeout: 20000 },
    )
  result.before = await status()
  const first = await ctrl('status', id)
  const initial = await pairs()
  result.reload = Date.now()
  if (crash) {
    assert.ok(initial.length >= 2)
    const crashed = p.waitForEvent('crash')
    const session = await ctx.newCDPSession(p)
    void session.send('Page.crash').catch(() => {})
    await crashed
    result.crashed = Date.now()
    await p.close().catch(() => {})
    p = await ctx.newPage()
    await p.goto(url, { waitUntil: 'networkidle' })
    await p.locator('.record').click()
    await p.locator('.history-top').waitFor()
    const recovered = await pairs()
    assert.deepEqual(recovered.slice(0, initial.length), initial)
    result.recoveredPairs = initial.length
    await p.getByRole('button', { name: 'Resume translation' }).click()
  } else await p.reload()
  await captions()
  result.after = await status()
  const next = await ctrl('status', id)
  result.epoch = next.epoch
  result.reused = first.agentId === next.agentId && !!first.agentId
  if (crash) {
    await p.waitForFunction(readPairs, initial.length)
    result.gapMarked = (await p.locator('.gap').count()) > 0
    result.sameRecord = await p.evaluate((id) => sessionStorage.getItem('tyLast') === id, id)
    assert.ok(result.gapMarked && result.sameRecord)
  }
  await p.getByRole('button', { name: 'Stop Translation' }).click()
  await p.waitForFunction(() => document.querySelector('.status').textContent === 'Microphone off', null, {
    timeout: 35000,
  })
  assert.ok(result.reused && next.epoch === 2 && result.ops.filter((x) => x === '/api/start').length === 1)
  assert.ok(result.after.rows >= result.before.rows)
  if (crash) {
    const finished = await pairs()
    assert.deepEqual(finished.slice(0, initial.length), initial)
    await p.reload({ waitUntil: 'networkidle' })
    await p.locator('.record').click()
    await p.locator('.history-top').waitFor()
    assert.deepEqual(await pairs(), finished)
    assert.ok((await p.locator('.gap').count()) > 0)
    result.reloadedPairs = finished.length
    assert.ok(!result.deadline && result.reloadedPairs > result.recoveredPairs)
  }
  result.complete = true
} catch (e) {
  result.failure = e.name
  result.after = await status().catch(() => null)
  process.exitCode = 1
} finally {
  clearTimeout(deadline)
  try {
    if (id) {
      let r = await ctrl('stop', id)
      for (let i = 0; i < 15 && r.phase !== 'stopped'; i++) {
        await new Promise((f) => setTimeout(f, 1500))
        r = await ctrl('status', id)
      }
      result.stop = r.proof
      if (r.phase !== 'stopped') process.exitCode = 1
    }
  } finally {
    await browser.close()
    await writeFile(output, JSON.stringify(result, null, 2), { mode: 0o600 })
    console.log(result)
  }
}
