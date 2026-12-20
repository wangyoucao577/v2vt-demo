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
const url = 'http://127.0.0.1:4174'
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
const p = await ctx.newPage()
const result = { start: Date.now(), ops: [], errors: [] }
p.on('request', (r) => {
  if (r.url().startsWith(url + '/api/')) result.ops.push(new URL(r.url()).pathname)
})
p.on('pageerror', (e) => result.errors.push(e.name))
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
    rows: document.querySelectorAll('article').length,
    issue: document.querySelector('aside')?.textContent,
    messages: Number(document.querySelector('[data-stat=messages]')?.textContent || 0),
  }))
const captions = () =>
  p.waitForFunction(
    () => Number(document.querySelector('[data-stat=translationFinal]')?.textContent || 0) > 0,
    null,
    { timeout: 35000 },
  )
let id
try {
  await p.goto(url, { waitUntil: 'networkidle' })
  await p.getByRole('button', { name: 'Start Translation' }).click()
  await p.waitForFunction(() => sessionStorage.getItem('tyLast'))
  id = await p.evaluate(() => sessionStorage.getItem('tyLast'))
  await captions()
  result.before = await status()
  const first = await ctrl('status', id)
  result.reload = Date.now()
  await p.reload()
  await captions()
  result.after = await status()
  const next = await ctrl('status', id)
  result.epoch = next.epoch
  result.reused = first.agentId === next.agentId && !!first.agentId
  await p.getByRole('button', { name: 'Stop Translation' }).click()
  await p.waitForFunction(
    () => document.querySelector('.status').textContent === 'Microphone off',
    null,
    { timeout: 35000 },
  )
  assert.ok(
    result.reused && next.epoch === 2 && result.ops.filter((x) => x === '/api/start').length === 1,
  )
  assert.ok(result.after.rows >= result.before.rows)
  result.complete = true
} catch (e) {
  result.failure = e.name
  result.after = await status()
  process.exitCode = 1
} finally {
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
