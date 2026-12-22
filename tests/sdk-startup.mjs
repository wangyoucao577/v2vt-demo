import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

// Exercise the shipped modules under the actual Worker response headers. All requests are
// fulfilled in-process. Only static files and a synthetic configuration are available.
export async function checkSdkStartup(origin, assets, readAsset) {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--use-fake-device-for-media-stream', '--disable-background-networking'],
  })
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block', locale: 'en-US' })
    const page = await ctx.newPage()
    const api = []
    const fetched = new Set()
    let failOnce = false
    const rtmAsset = assets.find((s) => /\/agora-rtm-.+\.js$/.test(s))
    await ctx.routeWebSocket('**/*', (socket) => socket.close())
    await ctx.route('**/*', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin !== origin) return route.abort()
      const path = url.pathname
      if (path.startsWith('/api/')) api.push(path)
      if (path === '/api/config')
        return route.fulfill({ json: { local: true, enabled: false, pairs: [['en-US', 'zh-CN']] } })
      if (req.method() !== 'GET' || (path !== '/' && !assets.includes(path))) return route.abort()
      if (path === rtmAsset && failOnce) {
        failOnce = false
        return route.abort('connectionreset')
      }
      const resource = await readAsset(path)
      fetched.add(path)
      return route.fulfill({
        status: resource.status,
        headers: Object.fromEntries(resource.headers),
        body: Buffer.from(await resource.arrayBuffer()),
      })
    })
    await page.addInitScript(() => {
      window.micRequests = 0
      window.blocked = []
      navigator.mediaDevices.getUserMedia = async () => {
        window.micRequests++
        throw new Error('Microphone forbidden in SDK check')
      }
      window.addEventListener('securitypolicyviolation', (e) => window.blocked.push(e.effectiveDirective))
    })
    page.setDefaultTimeout(10000)
    await page.goto(origin)
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'Check SDKs', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('[data-stat=sdk],aside'))
    const rtcVersion = await page.locator('[data-stat=sdk]').allTextContents()
    const policy = await page.evaluate(() => window.blocked)
    assert.equal(await page.locator('aside').count(), 0, 'SDK check failed: ' + policy.join(','))
    assert.match(rtcVersion[0] ?? '', /^\d+\.\d+\.\d+$/, 'RTC initialization failed: ' + policy.join(','))
    assert.ok(rtmAsset && fetched.has(rtmAsset), 'Missing RTM SDK request')
    // Check the second constructor without signing in, joining a channel or publishing audio.
    const result = await page.evaluate(async (path) => {
      const bundle = await import(path)
      const { RTM } = Object.values(bundle).find((v) => v?.default?.RTM).default
      const rtm = new RTM('a'.repeat(32), '42', { logUpload: false, logLevel: 'none' })
      return { client: typeof rtm.login, mic: window.micRequests, blocked: window.blocked }
    }, rtmAsset)
    assert.deepEqual(result, { client: 'function', mic: 0, blocked: [] })
    assert.deepEqual(api, ['/api/config'])
    failOnce = true
    await page.reload()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'Check SDKs', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('[data-stat=sdk],aside'))
    assert.equal(failOnce, false)
    const message = await page.locator('aside').allTextContents()
    assert.equal(message.length, 0, 'One interrupted RTM request: ' + message.join(' '))
  } finally {
    await browser.close()
  }
}
