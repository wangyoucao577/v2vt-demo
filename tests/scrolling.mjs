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
