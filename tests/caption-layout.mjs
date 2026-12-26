import assert from 'node:assert/strict'
import { observe } from './captions.mjs'
import { changeLanguage } from './interface-language.mjs'

async function geometry(page) {
  return page.locator('.reader').evaluate(async (reader) => {
    // Rows outside the viewport are laid out lazily, including after a layout change.
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame)
    const rows = [...reader.querySelectorAll('article')]
    const top = reader.getBoundingClientRect().top
    const first = rows.find((row) => row.getBoundingClientRect().bottom > top)
    const last = rows.at(-1)
    const rect = (node) => {
      if (!node) return null
      const { x, y, width, height } = node.getBoundingClientRect()
      return { x, y, width, height }
    }
    return {
      count: rows.length,
      first: first.dataset.row,
      offset: first.getBoundingClientRect().top - top,
      distance: reader.scrollHeight - reader.scrollTop - reader.clientHeight,
      overflow: reader.scrollWidth - reader.clientWidth,
      last: rect(last),
      previous: rect(rows.at(-2)),
      original: rect(last.querySelector('[data-side=original]')),
      translation: rect(last.querySelector('[data-side=translation]')),
    }
  })
}

export async function checkCaptionLayout(browser, url, mockRoute, dir) {
  const desktop = { width: 1440, height: 900 }
  const page = await browser.newPage({
    viewport: desktop,
    permissions: ['microphone'],
    serviceWorkers: 'block',
  })
  const errors = []
  const button = (name) => page.getByRole('button', { name, exact: true })
  const side = button('Side by side')
  const stacked = button('Stacked')
  const original = page.getByLabel('Original', { exact: true })
  const translation = page.getByLabel('Translation', { exact: true })
  const send = async (...args) => {
    await page.evaluate((data) => window.sendCaption(...data), args)
    await page.locator('.reader article').last().getByText(args[2], { exact: true }).waitFor()
    return geometry(page)
  }
  const checkStacked = async (id, name) => {
    const results = []
    for (const sourceFirst of [true, false]) {
      const side = sourceFirst ? 'original' : 'translation'
      const first = await send(id, sourceFirst, sourceFirst ? 'Ready?' : '好了。')
      const pair = await send(id++, !sourceFirst, sourceFirst ? '准备好了吗？' : 'Ready.')
      assert.ok(pair.original.y + pair.original.height <= pair.translation.y)
      for (const part of ['previous', 'last', side]) {
        assert.ok(Math.abs(first[part].y - pair[part].y) <= 1)
        assert.ok(Math.abs(first[part].height - pair[part].height) <= 1)
      }
      assert.ok(Math.abs(pair.distance) <= 1)
      results.push({ first, pair })
    }
    await observe(page, dir, name, results)
  }
  try {
    page.setDefaultTimeout(7500)
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/*', mockRoute)
    await page.goto(url)
    assert.equal(await stacked.getAttribute('aria-pressed'), 'true')
    await button('Start Translation').click()
    await page.waitForFunction(() => typeof window.sendCaption === 'function')
    await page.evaluate(() => {
      for (let i = 0; i < 48; i++) {
        window.sendCaption(i, true, 'Question ' + (i + 1))
        window.sendCaption(i, false, '问题 ' + (i + 1))
      }
    })
    await page.locator('.reader article').nth(47).waitFor()
    const before = await geometry(page)
    assert.ok(before.original.y + before.original.height <= before.translation.y)
    await side.click()
    const columns = await geometry(page)
    assert.equal(columns.count, before.count)
    assert.ok(columns.original.x + columns.original.width < columns.translation.x)
    assert.equal(columns.original.y, columns.translation.y)
    const textWidth = columns.original.width + columns.translation.width
    assert.ok(Math.abs(columns.original.width / textWidth - 0.45) < 0.01)
    assert.ok(columns.last.height < before.last.height)
    assert.ok(Math.abs(columns.distance) <= 1)

    // A late counterpart must fill the reserved cell without moving earlier short sentences.
    const draft = await send(48, true, 'How', false)
    assert.equal(draft.translation, null)
    const left = await send(48, true, 'How many?')
    const paired = await send(48, false, '多少箱？')
    assert.deepEqual(left.original, paired.original)
    assert.deepEqual(draft.last, paired.last)
    const right = await send(49, false, '十五箱。')
    assert.equal(right.original, null)
    assert.equal(right.translation.x, paired.translation.x)
    const completed = await send(49, true, 'Fifteen.')
    assert.deepEqual(right.translation, completed.translation)
    assert.deepEqual(right.last, completed.last)
    assert.equal(completed.count, 50)
    await observe(page, dir, 'F17-columns', { before, columns, draft, left, paired, right, completed })

    const last = page.locator('.reader article').last()
    const opacity = () => last.locator('time').evaluate((el) => getComputedStyle(el).opacity)
    await page.mouse.move(0, 0)
    assert.equal(await opacity(), '0')
    assert.equal(await last.locator('div').evaluate((el) => getComputedStyle(el).borderTopWidth), '0px')
    await last.hover()
    assert.equal(await opacity(), '1')
    assert.deepEqual((await geometry(page)).last, completed.last)
    await stacked.click()
    await checkStacked(50, 'F17-stacked')
    await side.click()

    for (const toggle of [original, translation]) {
      await toggle.uncheck()
      assert.ok(await side.isDisabled())
      const one = await geometry(page)
      assert.ok((one.original || one.translation).width > textWidth)
      await toggle.check()
      assert.equal(await side.getAttribute('aria-pressed'), 'true')
    }
    await page.getByLabel('Text size', { exact: true }).selectOption('4')
    assert.ok(await side.isDisabled())
    assert.equal(await stacked.getAttribute('aria-pressed'), 'true')
    await page.getByLabel('Text size', { exact: true }).selectOption('0')
    const separator = page.getByRole('separator', { name: 'Resize sidebar' })
    await separator.press('End')
    await page.locator('.caption-layout button:disabled').waitFor()
    await separator.press('Enter')
    await page.locator('.reader.columns').waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('.reader.columns').waitFor({ state: 'detached' })
    const phone = await geometry(page)
    assert.ok(phone.original.y + phone.original.height <= phone.translation.y)
    assert.equal(phone.overflow, 0)
    await checkStacked(52, 'F17-narrow')
    await page.setViewportSize(desktop)
    await page.locator('.reader.columns').waitFor()
    await changeLanguage(page, 'zh-CN')
    assert.equal(await button('左右').getAttribute('aria-pressed'), 'true')
    await changeLanguage(page, 'en-US')

    await page.locator('.reader').hover()
    await page.mouse.wheel(0, -1400)
    await button('Back to latest').waitFor()
    const paused = await geometry(page)
    for (const mode of [stacked, side]) {
      await mode.click()
      const reading = await geometry(page)
      assert.equal(reading.first, paused.first)
      assert.ok(Math.abs(reading.offset - paused.offset) <= 1)
    }
    await button('Back to latest').click()
    const long = await send(54, true, 'A long uninterrupted line '.repeat(12).trim())
    assert.ok(long.original.height > completed.original.height)
    assert.equal(long.overflow, 0)
    await button('Stop Translation').click()
    await button('Start Translation').waitFor()
    await page.reload()
    await page.locator('.record').click()
    await page.locator('.history-top').waitFor()
    await page.locator('.reader.columns').waitFor()
    const warning = page.locator('article').last().getByText('Incomplete')
    await warning.scrollIntoViewIfNeeded()
    const history = await geometry(page)
    assert.equal(history.count, 55)
    assert.equal(await page.locator('article time.on-demand').count(), 0)
    assert.equal(history.original.x, completed.original.x)
    assert.ok((await warning.boundingBox()).y >= history.original.y + history.original.height)
    await observe(page, dir, 'F17-history', { phone, paused, long, history })
    await stacked.click()
    await page.reload()
    assert.equal(await stacked.getAttribute('aria-pressed'), 'true')
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}
