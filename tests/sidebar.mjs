import assert from 'node:assert/strict'
import { changeLanguage } from './interface-language.mjs'

export async function checkSidebar(browser, url, mockRoute) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const errors = []
  try {
    page.setDefaultTimeout(5000)
    page.on('pageerror', (error) => errors.push(error.message))
    await page.routeWebSocket('**/*', (socket) => socket.close())
    await page.route('**/*', mockRoute)
    await page.goto(url)
    const rail = page.locator('.rail')
    const separator = page.getByRole('separator', { name: 'Resize sidebar' })
    const width = async () => Math.round((await rail.boundingBox()).width)
    const trigger = (name) => page.getByRole('button', { name, exact: true })
    await separator.waitFor()
    assert.equal(await rail.locator('select').count(), 0)
    const initial = await width()
    const grip = await separator.boundingBox()
    await page.mouse.move(grip.x + grip.width / 2, 200)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width / 2 + 210, 200, { steps: 10 })
    await page.mouse.up()
    assert.equal(await width(), initial + 210)
    await page.reload()
    await separator.waitFor()
    assert.equal(await width(), initial + 210)
    await separator.press('ArrowLeft')
    assert.equal(await width(), initial + 200)
    await separator.press('End')
    assert.equal(await width(), 800)
    await page.setViewportSize({ width: 1100, height: 750 })
    await page.waitForFunction(() => document.querySelector('.workspace').clientWidth >= 640)
    assert.equal(await width(), 460)
    for (const lang of ['zh-CN', 'en-US']) {
      await changeLanguage(page, lang)
      const overflow = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.toolbar,footer,.paper,.rail nav,.brand,.records')).some(
          (el) => el.scrollWidth > el.clientWidth + 1,
        ),
      )
      assert.ok(!overflow)
      assert.ok(await page.locator('.toolbar-diagnostics').isVisible())
    }
    await page.setViewportSize({ width: 1440, height: 850 })
    await page.waitForFunction(() => document.querySelector('.rail').offsetWidth === 800)
    await separator.press('Home')
    assert.ok((await width()) < initial)
    await separator.dblclick()
    assert.equal(await width(), initial)
    await trigger('Hide sidebar').click()
    assert.ok(await rail.isHidden())
    assert.equal((await page.locator('.workspace').boundingBox()).width, 1440)
    await page.reload()
    await trigger('Show sidebar').waitFor()
    assert.ok(await rail.isHidden())
    await page.setViewportSize({ width: 390, height: 844 })
    await trigger('Open menu').click()
    await page.getByRole('navigation').getByRole('button', { name: 'Settings' }).click()
    await page.getByLabel('Interface language').selectOption('zh-CN')
    await trigger('关闭').click()
    await page.setViewportSize({ width: 1440, height: 850 })
    await trigger('显示侧栏').click()
    assert.equal(await width(), initial)
    assert.ok(await trigger('隐藏侧栏').isVisible())
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}
