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
    const fetched = []
    let failOnce
    const rtmAsset = assets.find((s) => /\/agora-rtm-.+\.js$/.test(s))
    await ctx.routeWebSocket('**/*', (socket) => socket.close())
    await ctx.route('**/*', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin !== origin) return route.abort()
      const path = url.pathname
      if (path.startsWith('/api/')) api.push(path)
      if (path === '/api/config')
        return route.fulfill({ json: { github: true, enabled: true, pairs: [['en-US', 'zh-CN']] } })
      if (req.method() !== 'GET' || (path !== '/' && !assets.includes(path))) return route.abort()
      fetched.push(path)
      if (path === failOnce) {
        failOnce = undefined
        return route.abort('connectionreset')
      }
      const resource = await readAsset(path)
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
    async function check(interrupt) {
      failOnce = interrupt
      fetched.length = 0
      api.length = 0
      await page.goto(origin)
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await page.getByRole('button', { name: 'Check SDKs', exact: true }).click()
      const status = page.getByRole('dialog').getByRole('status').filter({ hasText: /loaded|SDK check/ })
      await status.waitFor()
      assert.equal(failOnce, undefined)
      assert.equal(await status.innerText(), 'RTC and RTM loaded', 'SDK check: ' + (interrupt || 'cold load'))
      if (interrupt) assert.equal(fetched.filter((p) => p === interrupt).length, 2)
      assert.deepEqual(api, ['/api/config'])
      assert.equal(await page.evaluate(() => window.micRequests), 0)
      assert.deepEqual(await page.evaluate(() => window.blocked), [])
    }
    await check()
    assert.ok(rtmAsset && fetched.includes(rtmAsset), 'Missing RTM SDK request')
    // Check the second constructor without signing in, joining a channel or publishing audio.
    const result = await page.evaluate(async (path) => {
      const bundle = await import(path)
      const { RTM } = Object.values(bundle).find((v) => v?.default?.RTM).default
      const rtm = new RTM('a'.repeat(32), '42', { logUpload: false, logLevel: 'none' })
      return { client: typeof rtm.login, mic: window.micRequests, blocked: window.blocked }
    }, rtmAsset)
    assert.deepEqual(result, { client: 'function', mic: 0, blocked: [] })
    assert.deepEqual(api, ['/api/config'])
    for (const asset of assets.filter((path) => /\/agora/i.test(path))) await check(asset)
  } finally {
    await browser.close()
  }
}

// These cases use a separate fake-media context and synthetic SDKs from the UI tests.
export async function checkStartupFailures(browser, url, mockRoute) {
  for (const fault of ['offline-file', 'rtc-constructor', 'rtm-constructor']) {
    const page = await browser.newPage({ permissions: ['microphone'], serviceWorkers: 'block' })
    try {
      const calls = []
      let downloads = 0
      await page.routeWebSocket('**/*', (socket) => socket.close())
      await page.route('**/*', async (route) => {
        const path = new URL(route.request().url()).pathname
        if (path.startsWith('/api/')) calls.push(path.slice(5))
        if (path.startsWith('/assets/agora-rtm-') && fault === 'offline-file') {
          downloads++
          return route.abort('connectionreset')
        }
        if (path.startsWith('/assets/AgoraRTC_N-production-') && fault === 'rtc-constructor')
          return route.fulfill({
            contentType: 'text/javascript',
            body: `const api={VERSION:'test',setLogLevel(){},disableLogUpload(){},
              checkSystemRequirements:()=>true,createClient(){throw new TypeError('private detail')}}
              export default api;export const A={default:api}`,
          })
        // The RTM bundle imports RTC internals. Keep its fixture separate when replacing RTC.
        if (path.startsWith('/assets/agora-rtm-'))
          return route.fulfill({
            contentType: 'text/javascript',
            body: `const api={RTM:class{constructor(){if (${fault === 'rtm-constructor'}) throw new TypeError('private detail')}}}
              export default api;export const a={default:api}`,
          })
        return mockRoute(route)
      })
      await page.addInitScript(() => {
        const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
        window.tracks = []
        navigator.mediaDevices.getUserMedia = async (options) => {
          const stream = await gum(options)
          window.tracks.push(...stream.getTracks())
          return stream
        }
      })
      page.setDefaultTimeout(8000)
      await page.goto(url)
      const start = page.getByRole('button', { name: 'Start Translation', exact: true }).first()
      await start.click()
      const banner = page.locator('aside')
      await banner.waitFor()
      await start.waitFor()
      await page.waitForFunction(() => window.tracks.length && window.tracks.every((t) => t.readyState === 'ended'))
      const error = await banner.innerText()
      assert.doesNotMatch(error, /private detail|Operation failed/)
      if (fault === 'offline-file') {
        assert.match(error, /RTM SDK download failed/)
        assert.equal(downloads, 2)
        assert.equal(await page.locator('.record').count(), 0)
        assert.deepEqual(calls, ['config'])
      } else {
        assert.match(
          error,
          fault === 'rtc-constructor' ? /Initializing RTC · TypeError/ : /Initializing RTM · TypeError/,
        )
        assert.deepEqual(calls, ['config', 'prepare'])
      }
    } finally {
      await page.close()
    }
  }
}
