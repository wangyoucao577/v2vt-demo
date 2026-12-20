import assert from 'node:assert/strict'
import { observe } from './captions.mjs'

// Use the local unconfigured Worker and Chrome's fake devices. No SDK or remote operations.
export async function checkLocalInput(browser, url, dir) {
  const page = await browser.newPage({ permissions: ['microphone'], serviceWorkers: 'block' })
  const unexpected = []
  const pending = Promise.withResolvers()
  try {
    page.setDefaultTimeout(8000)
    page.on('pageerror', () => unexpected.push('page error'))
    await page.routeWebSocket('**/*', (socket) => {
      unexpected.push('websocket')
      return socket.close()
    })
    await page.route('**/*', (route) => {
      const { origin, pathname } = new URL(route.request().url())
      if (
        origin === url &&
        (pathname === '/' || pathname === '/api/config' || pathname.startsWith('/assets/'))
      )
        return route.continue()
      unexpected.push('unexpected request')
      return route.abort()
    })
    await page.addInitScript(() => {
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      window.inputs = []
      navigator.mediaDevices.getUserMedia = async (opts) => {
        const stream = await open(opts)
        window.inputs.push(...stream.getAudioTracks())
        return stream
      }
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.route(url + '/api/config', async (route) => {
      await pending.promise
      await route.continue()
    })
    await page.goto(url)
    // Hold the configuration response until local capture is already running.
    assert.ok(await button('Start Translation').isDisabled())
    await button('Test microphone').click()
    await page.getByRole('heading', { name: 'Local microphone test' }).waitFor()
    await page.waitForFunction(() => window.inputs.some((t) => t.readyState === 'live'))
    const config = page.waitForResponse(url + '/api/config')
    pending.resolve()
    const result = await config
    assert.equal(result.status(), 200)
    const { local, configured, enabled } = await result.json()
    assert.ok(local && configured === false && enabled === false)
    await button('Diagnostics').click()
    const panel = page.getByRole('dialog', { name: 'Diagnostics' })
    const value = (name) => panel.getByText(name, { exact: true }).locator('+ dd')
    await value('Nonzero samples')
      .filter({ hasText: /^[1-9]/ })
      .waitFor()
    const sample = await panel
      .locator('dl div')
      .evaluateAll((rows) =>
        Object.fromEntries(
          rows.map((row) => [row.querySelector('dt').innerText, row.querySelector('dd').innerText]),
        ),
      )
    assert.equal(sample['Last microphone request'], 'Granted')
    assert.equal(sample['Audio track'], 'Live')
    assert.ok(Number(sample['Sample rate · Hz']) > 0 && Number(sample['Analysis windows']) > 0)
    assert.ok(Number(sample.Peak) > 0 && Number(sample['Input · ms']) >= 0)
    assert.equal(sample['Server audio evidence'], 'Unknown')
    assert.equal(sample['Server subscription evidence'], 'Unknown')
    assert.equal(sample.Publication, '—')
    assert.match(await panel.locator('.diag > p').first().innerText(), /Chrome.*RTC .*RTM /s)
    await observe(page, dir, 'F29-local', sample)
    await button('Close').click()
    await button('End test').click()
    await page.waitForFunction(
      () => window.inputs.length && window.inputs.every((t) => t.readyState === 'ended'),
    )
    await button('Diagnostics').click()
    assert.equal(await value('Audio track').innerText(), 'Off')
    const ended = await page.evaluate(() => window.inputs.map((t) => t.readyState))
    await observe(page, dir, 'F08-stopped', {
      configured,
      enabled,
      ended,
      nonzero: sample['Nonzero samples'],
      unexpected,
    })
    await button('Close').click()
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException('', 'NotAllowedError')
      }
    })
    await button('Test microphone').click()
    await page.getByRole('alert').filter({ hasText: 'Microphone permission denied' }).waitFor()
    await observe(page, dir, 'F08-denied', { alert: await page.getByRole('alert').innerText() })
    assert.deepEqual(unexpected, [])
  } finally {
    pending.resolve()
    await page.close()
  }
}
