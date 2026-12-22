import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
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
    const rtcAsset = assets.find((s) => /\/AgoraRTC_N-production-.+\.js$/.test(s))
    const rtmAsset = assets.find((s) => /\/agora-rtm-.+\.js$/.test(s))
    const require = createRequire(import.meta.url)
    for (const [asset, pkg] of [
      [rtcAsset, 'agora-rtc-sdk-ng'],
      [rtmAsset, 'agora-rtm-sdk'],
    ]) {
      assert.ok(asset, 'Missing local SDK asset')
      const data = await readAsset(asset)
      assert.ok(Buffer.from(await data.arrayBuffer()).equals(await readFile(require.resolve(pkg))))
    }
    await ctx.routeWebSocket('**/*', (socket) => socket.close())
    await ctx.route('**/*', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin !== origin) return route.abort()
      const path = url.pathname
      if (path.startsWith('/api/')) api.push(path)
      if (path === '/api/config')
        return route.fulfill({
          json: { github: true, configured: true, enabled: true, pairs: [['en-US', 'zh-CN']] },
        })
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
      for (const sdk of [rtcAsset, rtmAsset])
        assert.equal(fetched.filter((p) => p === sdk).length, interrupt === sdk ? 2 : 1)
      assert.deepEqual(api, ['/api/config'])
      assert.equal(await page.evaluate(() => window.micRequests), 0)
      assert.deepEqual(await page.evaluate(() => window.blocked), [])
    }
    await check()
    assert.ok(rtmAsset && fetched.includes(rtmAsset), 'Missing RTM SDK request')
    // Check the second constructor without signing in, joining a channel or publishing audio.
    const result = await page.evaluate(() => {
      const { RTM } = window.AgoraRTM
      const rtm = new RTM('a'.repeat(32), '42', { logUpload: false, logLevel: 'none' })
      return { client: typeof rtm.login, mic: window.micRequests, blocked: window.blocked }
    })
    assert.deepEqual(result, { client: 'function', mic: 0, blocked: [] })
    assert.deepEqual(api, ['/api/config'])
    for (const asset of assets.filter((path) => /\/agora/i.test(path))) await check(asset)

    // Simulate browsers with intact transceiver APIs but a missing or unusable peer constructor.
    for (const unavailable of ['missing', 'not-constructible', 'blocked']) {
      fetched.length = 0
      api.length = 0
      await page.goto(origin)
      await page.evaluate((mode) => {
        window.savedPeer = window.RTCPeerConnection
        window.savedLegacyPeer = window.webkitRTCPeerConnection
        window.webkitRTCPeerConnection = undefined
        window.RTCPeerConnection =
          mode === 'missing'
            ? undefined
            : mode === 'not-constructible'
              ? () => {}
              : class {
                  constructor() {
                    throw new DOMException('private detail', 'NotAllowedError')
                  }
                }
      }, unavailable)
      const hint = unavailable === 'missing' ? /WebRTC is unavailable.*RTCPeerConnection/ : /WebRTC could not create/
      await page.getByRole('button', { name: 'Start Translation', exact: true }).first().click()
      assert.match(await page.locator('aside').innerText(), hint)
      assert.equal(await page.locator('.record').count(), 0)
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      const checkButton = page.getByRole('button', { name: 'Check SDKs', exact: true })
      await checkButton.click()
      const dialog = page.getByRole('dialog')
      const feedback = await dialog.getByRole('status').filter({ hasText: 'SDK check' }).innerText()
      assert.match(feedback, hint)
      assert.doesNotMatch(feedback, /private detail|TypeError/)
      assert.equal(await page.evaluate(() => window.micRequests), 0)
      assert.deepEqual(api, ['/api/config'])
      assert.ok(!fetched.includes(rtcAsset) && !fetched.includes(rtmAsset))
      await page.evaluate(() => {
        window.RTCPeerConnection = window.savedPeer
        window.webkitRTCPeerConnection = window.savedLegacyPeer
      })
      await checkButton.click()
      await dialog.getByText('RTC and RTM loaded', { exact: true }).waitFor()
      assert.equal(await page.locator('aside').count(), 0)
      assert.equal(await page.evaluate(() => window.micRequests), 0)
    }

    // A browser-side exception should identify the failed operation, never its raw message.
    for (const [stage, inject] of [
      ['RTC SDK execution', 'throw new TypeError("private detail")'],
      ['RTC log level', 'window.AgoraRTC.setLogLevel = fail'],
      ['RTC log upload', 'window.AgoraRTC.disableLogUpload = fail'],
      ['RTC browser check', 'window.AgoraRTC.checkSystemRequirements = fail'],
    ]) {
      await page.route(
        origin + rtcAsset,
        (route) =>
          route.fulfill({
            contentType: 'application/javascript',
            body: `function fail(){throw new TypeError('private detail')}
              window.AgoraRTC={createClient(){},setLogLevel(){},disableLogUpload(){},checkSystemRequirements(){return true}}
              ${inject}`,
          }),
        { times: 1 },
      )
      await page.goto(origin)
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await page.getByRole('button', { name: 'Check SDKs', exact: true }).click()
      const status = page.getByRole('dialog').getByRole('status').filter({ hasText: 'SDK check' })
      const text = await status.innerText()
      assert.ok(text.includes(stage) && text.includes('TypeError'), 'Missing phase: ' + stage)
      assert.doesNotMatch(text, /private detail|https?:\/\//)
      assert.equal(await page.evaluate(() => window.micRequests), 0)
    }
    assert.ok(api.every((op) => op === '/api/config'))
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
            body: `window.AgoraRTC={VERSION:'test',setLogLevel(){},disableLogUpload(){},
              checkSystemRequirements:()=>true,createClient(){throw new TypeError('private detail')}}`,
          })
        if (path.startsWith('/assets/agora-rtm-'))
          return route.fulfill({
            contentType: 'text/javascript',
            body: `window.AgoraRTM={RTM:class{constructor(){
              if (${fault === 'rtm-constructor'}) throw new TypeError('private detail')
            }}}`,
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
