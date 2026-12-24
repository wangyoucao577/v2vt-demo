import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

export async function checkGapRecovery(browser, url, mockRoute) {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  try {
    page.setDefaultTimeout(12000)
    await page.route('**/*', mockRoute)
    // Exercise an agent that takes longer than the caption timeout to become ready.
    await page.route(url + '/api/start', async (route) => {
      await delay(8500)
      await page.evaluate(() => (window.mockReady = performance.now()))
      await mockRoute(route)
    })
    await page.goto(url)
    await page.getByLabel('Original', { exact: true }).check()
    // Keep audio and uploads active while only the original caption advances.
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const audio = new AudioContext()
        const stream = audio.createMediaStreamDestination()
        const tone = audio.createOscillator()
        window.volume = audio.createGain()
        tone.connect(window.volume).connect(stream)
        tone.start()
        await audio.resume()
        return stream.stream
      }
    })
    await page.getByRole('button', { name: 'Start Translation', exact: true }).first().click()
    await page.locator('.status').filter({ hasText: 'Listening' }).waitFor()
    const noCaptions = page.locator('aside').filter({ hasText: 'no captions' })
    await noCaptions.waitFor()
    const elapsed = await page.evaluate(() => performance.now() - window.mockReady)
    assert.ok(elapsed >= 8000 && elapsed < 10000, 'Caption timeout must start at readiness')
    await page.evaluate(() => (window.volume.gain.value = 0))
    await noCaptions.waitFor({ state: 'hidden', timeout: 5000 })
    assert.equal(await page.locator('[data-stat=gaps]').textContent(), '1')
    const gaps = page.locator('.reader .gap')
    const open = gaps.filter({ hasText: '…' })
    await page.evaluate(() => {
      window.sendCaption(1, false, 'first')
      window.volume.gain.value = 1
      window.revisions = 0
      window.feed = setInterval(() => window.sendCaption(2, true, String(++window.revisions), false), 200)
    })
    await gaps.first().waitFor()
    assert.equal(await open.count(), 0)
    await page.locator('aside').filter({ hasText: 'Original received but no translation' }).waitFor()
    const initial = await page.evaluate(() => window.revisions)
    await page.waitForFunction((n) => window.revisions >= n + 8, initial)
    await page.evaluate(() => {
      clearInterval(window.feed)
      window.sendCaption(1, false, 'first') // duplicate
      window.sendCaption(1, false, 'old', false) // stale
      window.sendCaption(1, false, 'other') // conflicting final
      window.sendCaption(2, true, 'continued')
    })
    await page.locator('[data-side=original]').filter({ hasText: 'continued' }).waitFor()
    assert.equal(await gaps.count(), 2)
    assert.equal(await open.count(), 1)
    await page.evaluate(() => window.sendCaption(2, false, 'recovered'))
    await open.waitFor({ state: 'hidden' })

    // A separate interruption must still be recorded. In-flight updates cannot end a reconnect.
    await page.evaluate(() => window.setLinkState('SUSPENDED'))
    await page.locator('aside').filter({ hasText: 'RTM reconnecting' }).waitFor()
    await page.evaluate(() => window.sendCaption(3, false, 'in flight', false))
    await page.getByText('in flight', { exact: true }).waitFor()
    assert.equal(await gaps.count(), 3)
    assert.equal(await open.count(), 1)
    await page.evaluate(() => {
      window.setLinkState('CONNECTED')
      window.sendCaption(3, false, 'back')
    })
    await open.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'Stop Translation', exact: true }).first().click()
    await page.getByRole('button', { name: 'Start Translation', exact: true }).first().waitFor()
    // The diagnostic at the first warning must survive later captions and logout.
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (value) => (window.report = JSON.parse(value)) },
      })
    })
    await page.getByRole('button', { name: 'Diagnostics', exact: true }).first().click()
    await page.getByRole('button', { name: 'Copy report', exact: true }).click()
    const first = await page.evaluate(() => window.report.firstNoCaptions)
    assert.equal(first.stats.messages, 0)
    assert.equal(first.stats.subscription, 'Active')
    assert.equal(first.stats.publication, 'Published')
    assert.ok(first.stats.bytes > 0)
    assert.deepEqual([first.source, first.target], ['en-US', 'zh-CN'])
    await page.reload()
    await page.locator('[data-side=translation]').filter({ hasText: 'back' }).waitFor()
    assert.equal(await gaps.count(), 3)
    assert.equal(await open.count(), 0)
  } finally {
    await page.close()
  }
}
