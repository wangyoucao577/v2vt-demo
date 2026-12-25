import assert from 'node:assert/strict'
import { demoHtml } from '../poc/stt/bundle.mjs'

export async function checkSttDemo(browser) {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const url = 'https://offline.invalid/'
  const html = await demoHtml()
  const unexpected = []
  try {
    page.setDefaultTimeout(5000)
    page.on('pageerror', () => unexpected.push('page error'))
    await page.routeWebSocket('**/*', (route) => {
      unexpected.push('websocket')
      return route.close()
    })
    await page.route('**/*', (route) => {
      if (route.request().url() === url && route.request().isNavigationRequest())
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
      unexpected.push('network')
      return route.abort()
    })
    await page.addInitScript(() => {
      window.attempts = 0
      document.addEventListener('securitypolicyviolation', () => window.attempts++)
      navigator.mediaDevices.getUserMedia = async () => {
        window.attempts++
        throw Error('Capture forbidden')
      }
    })
    await page.goto(url)
    const engine = page.locator('#engine')
    const step = page.locator('#step')
    const rows = page.locator('.row')
    assert.equal(await engine.inputValue(), 'v2vt')
    for (const value of ['v2vt', 'stt']) {
      await engine.selectOption(value)
      await page.reload()
      assert.equal(await engine.inputValue(), value)
      await page.setViewportSize({ width: value === 'stt' ? 320 : 1200, height: 700 })
      await page.locator('#start').click()
      await rows.getByText('图书馆今天开门。').waitFor()
      assert.ok(await engine.isDisabled())
      assert.equal(await rows.locator('span').textContent(), '—')
      await step.click()
      await rows.getByText('The library is', { exact: true }).waitFor()
      assert.equal(await rows.locator('span').getAttribute('data-final'), 'false')
      await step.click()
      await rows.getByText('The library is open today.').waitFor()
      await step.click()
      await page.getByText('消息 4 / 6').waitFor()
      assert.equal(await rows.count(), 1)
      await step.click()
      await step.click()
      await rows.getByText('请带上借书证。').waitFor()
      assert.equal(await rows.count(), 2)
      assert.equal(await rows.locator('[data-final=true]').count(), 4)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      assert.ok(await step.isDisabled())
      await page.locator('#stop').click()
      await page.getByText('已结束 · 模拟').waitFor()
      assert.ok(await engine.isEnabled())
      assert.equal(await page.evaluate(() => window.attempts), 0)
    }
    assert.deepEqual(unexpected, [])
  } finally {
    await page.close()
  }
}
