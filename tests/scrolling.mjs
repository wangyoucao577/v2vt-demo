import assert from 'node:assert/strict'
import { observe } from './captions.mjs'
import { checkHistory } from './history.mjs'
import { watchLocks, exerciseLock, checkReleased } from './wake-lock.mjs'
import { watchTranslation } from './interface-continuity.mjs'

async function deliver(page, count) {
  const pairs = await page.evaluate((n) => window.deliver(n), count)
  await page.waitForFunction((n) => document.querySelectorAll('.reader article').length === n, count)
  return pairs
}

async function position(page) {
  return page.locator('.reader').evaluate(async (reader) => {
    // Allow layout and the application's ResizeObserver to settle without moving the viewport.
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
    const rows = [...reader.querySelectorAll('article')]
    const { top, bottom } = reader.getBoundingClientRect()
    const first = rows.find((row) => row.getBoundingClientRect().bottom > top)
    const last = rows.at(-1).querySelector('[data-side=translation]').getBoundingClientRect()
    return {
      count: rows.length,
      scrollTop: reader.scrollTop,
      distance: reader.scrollHeight - reader.clientHeight - reader.scrollTop,
      first: first.dataset.row,
      offset: first.getBoundingClientRect().top - top,
      latestVisible: last.height > 0 && last.top >= top && last.bottom <= bottom + 1,
      jump: !!document.querySelector('.latest'),
    }
  })
}

async function checkLatest(page, dir, name) {
  const state = await position(page)
  await observe(page, dir, name, state)
  assert.ok(Math.abs(state.distance) <= 1)
  assert.equal(state.latestVisible, true)
  assert.equal(state.jump, false)
  return state
}

export async function checkScrolling(browser, url, mockRoute, dir) {
  const ctx = await browser.newContext({
    viewport: { width: 1024, height: 700 },
    permissions: ['microphone', 'screen-wake-lock'],
    serviceWorkers: 'block',
  })
  try {
    const errors = []
    ctx.on('weberror', (e) => errors.push(e.error().message))
    ctx.setDefaultTimeout(7500)
    await ctx.route('**/*', mockRoute)
    const page = await ctx.newPage()
    await watchLocks(page)
    await page.goto(url)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.setViewportSize({ width: 1320, height: 834 })
    await page.getByLabel('Original', { exact: true }).check()
    const continuity = await watchTranslation(page)
    await button('Start Translation').click()
    await page.getByText('Listening', { exact: true }).first().waitFor()
    await exerciseLock(page, dir)
    await deliver(page, 2)
    await continuity.change('en-US', 'zh-CN')
    await deliver(page, 4)
    await continuity.change('zh-CN', 'en-US')
    await deliver(page, 6)
    await continuity.finish()
    await page.getByLabel('Original', { exact: true }).uncheck()
    await page.setViewportSize({ width: 1024, height: 700 })
    let previous = 0
    for (const count of [8, 12, 18]) {
      await deliver(page, count)
      const state = await checkLatest(page, dir, 'F19-follow-' + count)
      assert.ok(state.scrollTop > previous)
      previous = state.scrollTop
    }
    await page.locator('.reader').hover()
    await page.mouse.wheel(0, -720)
    await button('Back to latest').waitFor()
    const paused = await position(page)
    await observe(page, dir, 'F20-paused', paused)
    assert.ok(paused.distance > 300 && !paused.latestVisible)
    for (const count of [22, 26]) {
      await deliver(page, count)
      const state = await position(page)
      await observe(page, dir, 'F20-while-reading-' + count, state)
      assert.equal(state.first, paused.first)
      assert.ok(Math.abs(state.offset - paused.offset) <= 1)
      assert.ok(state.distance > paused.distance && state.jump && !state.latestVisible)
    }
    await button('Back to latest').click()
    const resumed = await checkLatest(page, dir, 'F21-return')
    assert.equal(resumed.count, 26)
    // Include multiple elapsed seconds in the history fixture.
    await page.waitForFunction(() => document.querySelector('footer time')?.textContent >= '00:00:02')
    const pairs = await deliver(page, 30)
    const following = await checkLatest(page, dir, 'F21-follow')
    assert.ok(following.scrollTop > resumed.scrollTop)
    await page.getByLabel('Original', { exact: true }).check()
    await button('Stop Translation').click()
    await button('Start Translation').waitFor()
    await continuity.checkStopped()
    await observe(page, dir, 'F04-switches', { simulated: true, samples: continuity.observations })
    await checkReleased(page, dir)
    await checkHistory(page, pairs, dir)
    assert.deepEqual(errors, [])
  } finally {
    await ctx.close()
  }
}

export async function checkParagraphScrolling(browser, url, mockRoute, dir) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    permissions: ['microphone'],
    serviceWorkers: 'block',
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const errors = []
  try {
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(7500)
    await page.route('**/*', mockRoute)
    await page.goto(url)
    await button('Side by side').click()
    await button('Start Translation').click()
    await page.waitForFunction(() => !!window.sendCaption)
    let next = 0
    const append = async (count) => {
      await page.evaluate(
        ([id, n]) => {
          // Questions cannot coalesce, so a stationary frame really tests follow behavior.
          for (let i = id; i < id + n; i++) {
            window.sendCaption(i, true, 'Ready ' + i + '?')
            window.sendCaption(i, false, '准备好了吗？')
          }
        },
        [next, count],
      )
      next += count
      await page
        .locator('.reader article')
        .nth(next - 1)
        .locator('[data-side=translation]')
        .waitFor()
      return position(page)
    }
    await append(18)
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
      await page.locator('.reader.columns').waitFor({ state: width === 1440 ? 'visible' : 'detached' })
      // Let new sizes settle before comparing successive single-row appends.
      const positions = [await append(3)]
      let moves = 0
      for (let i = 0; i < 12; i++) {
        const last = positions.at(-1)
        const current = await append(1)
        assert.ok(current.latestVisible && !current.jump && Math.abs(current.distance) <= 1)
        assert.ok(current.scrollTop >= last.scrollTop - 1)
        if (current.scrollTop > last.scrollTop + 1) moves++
        positions.push(current)
      }
      await observe(page, dir, 'F19-steps-' + width, { positions, moves })
      assert.ok(moves > 0 && moves <= 8)
    }
    await page.locator('.reader').hover()
    await page.mouse.wheel(0, -410)
    await button('Back to latest').waitFor()
    const paused = await position(page)
    const later = await append(5)
    assert.equal(later.first, paused.first)
    assert.ok(later.jump && Math.abs(later.offset - paused.offset) <= 1)
    await button('Back to latest').click()
    await checkLatest(page, dir, 'F19-resumed')
    await button('Stop Translation').click()
    await button('Start Translation').waitFor()
    assert.equal(await page.locator('article time').count(), next)
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}
