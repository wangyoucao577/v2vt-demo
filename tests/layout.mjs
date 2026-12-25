import assert from 'node:assert/strict'
import { observe } from './captions.mjs'

const phones = [
  [320, 568],
  [390, 844],
  [430, 932],
  [568, 320],
  [667, 375],
  [844, 390],
]

async function measure(page, live) {
  return page.evaluate(async (live) => {
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
    const controls = []
    const problems = []
    const selector =
      'header, .toolbar, .toolbar-diagnostics, .lang, .toggle, .size, footer, .status, .actions button, .empty h1, .empty button'
    for (const el of document.querySelectorAll(selector)) {
      const { x, y, width, height, right, bottom } = el.getBoundingClientRect()
      if (!width) continue
      const name = el.className || el.tagName
      controls.push({ name, x, y, width, height })
      if (
        x < -1 ||
        y < -1 ||
        right > innerWidth + 1 ||
        bottom > innerHeight + 1 ||
        el.scrollWidth > el.clientWidth + 1 ||
        el.scrollHeight > el.clientHeight + 1
      )
        problems.push(name)
    }
    const primary = document.querySelector(live ? '.actions .stop' : '.actions .primary')
    const b = primary.getBoundingClientRect()
    const reader = document.querySelector('.reader')
    const device = document.querySelector('footer .device span')
    const bars = document.querySelectorAll('footer [role=meter] i')
    const visibleBars = [...bars].filter((bar) => bar.getBoundingClientRect().width > 0).length
    if (live && visibleBars !== 12) problems.push('meter hidden')
    if (!live && device.scrollWidth > device.clientWidth + 1) problems.push('default device clipped')
    if (!primary.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)))
      problems.push('action obscured')
    if (!reader.clientHeight || reader.scrollWidth > reader.clientWidth + 1) problems.push('reader')
    return {
      controls,
      problems,
      action: primary.innerText,
      readerHeight: reader.clientHeight,
      visibleBars,
      viewport: [innerWidth, innerHeight],
      language: document.documentElement.lang,
    }
  }, live)
}

export async function checkMobileLayout(browser, url, mockRoute, dir) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    permissions: ['microphone'],
    serviceWorkers: 'block',
  })
  try {
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    page.setDefaultTimeout(7500)
    await page.route('**/*', mockRoute)
    await page.goto(url)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.getByText('Allow microphone access when prompted.').waitFor()
    for (const live of [false, true]) {
      if (live) {
        await button('开始同传').tap()
        await page.locator('.status').filter({ hasText: '正在收音' }).waitFor()
        await page.getByLabel('原文', { exact: true }).check()
        await page.evaluate(() => window.deliver())
        await page.locator('article [data-side=original]').first().waitFor()
      }
      for (const zh of live ? [true, false] : [false, true]) {
        const lang = zh ? 'zh-CN' : 'en-US'
        if ((await page.locator('html').getAttribute('lang')) !== lang) {
          await button(zh ? 'Open menu' : '打开菜单').tap()
          await page
            .getByRole('dialog')
            .getByLabel(zh ? 'Interface language' : '界面语言')
            .selectOption(lang)
          await button(zh ? '关闭' : 'Close').tap()
        }
        for (const [width, height] of phones) {
          await page.setViewportSize({ width, height })
          const state = await measure(page, live)
          const name = ['F27', lang, live ? 'live' : 'ready', width].join('-')
          await observe(page, dir, name, state)
          assert.deepEqual(state.viewport, [width, height], name)
          assert.deepEqual(state.problems, [], name + ' ' + state.problems)
          assert.equal(state.language, lang)
          assert.ok(await button(zh ? '打开菜单' : 'Open menu').isVisible())
          assert.ok(await page.locator('.toolbar-diagnostics').isHidden())
          assert.equal(
            state.action,
            live ? (zh ? '结束同传' : 'Stop Translation') : zh ? '开始同传' : 'Start Translation',
          )
        }
      }
    }
    await button('Stop Translation').tap()
    await button('Start Translation').waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}

export async function checkDesktopLayout(page, dir, live) {
  const original = page.viewportSize()
  const nav = page.getByRole('navigation')
  const desktops = [
    [960, 640],
    [1024, 768],
    [1099, 700],
    [1100, 700],
    [1280, 720],
    [1366, 768],
    [1920, 1080],
  ]
  for (const lang of ['en-US', 'zh-CN']) {
    const zh = lang === 'zh-CN'
    await nav.locator('select').selectOption(lang)
    for (const [width, height] of desktops) {
      await page.setViewportSize({ width, height })
      const state = await measure(page, live)
      state.sidebar = await nav.isVisible()
      const name = ['F28', lang, live ? 'live' : 'ready', width].join('-')
      await observe(page, dir, name, state)
      assert.deepEqual(state.problems, [], name + ' ' + state.problems)
      assert.equal(state.language, lang)
      assert.equal(state.sidebar, width >= 1100)
      assert.ok(state.readerHeight > height / 2)
      const diagnostics = page.locator('header').getByRole('button', { name: zh ? '诊断' : 'Diagnostics' })
      assert.ok(await diagnostics.evaluate((button) => {
        const box = button.getBoundingClientRect()
        const size = document.querySelector('.size').getBoundingClientRect()
        return box.width >= 44 && box.height >= 44 && box.x >= size.right && box.y < 40 &&
          innerWidth - box.right < 64 && button.contains(document.elementFromPoint(box.x + 22, box.y + 22))
      }), name)
      assert.ok(await page.locator('.rail .nav-diagnostics').isHidden())
      if (width === 1100 || width === 1366) {
        await diagnostics.click()
        await page.getByRole('dialog', { name: zh ? '诊断' : 'Diagnostics' }).waitFor()
        await page.keyboard.press('Escape')
        await page.getByRole('dialog').waitFor({ state: 'hidden' })
      }
      if (!state.sidebar) {
        await page.getByRole('button', { name: zh ? '打开菜单' : 'Open menu' }).click()
      }
      await nav.getByText(zh ? '历史记录' : 'History', { exact: true }).waitFor()
      if (!state.sidebar) await nav.getByRole('button', { name: zh ? '关闭' : 'Close' }).click()
    }
  }
  await page.setViewportSize(original)
  await nav.locator('select').selectOption('en-US')
}
