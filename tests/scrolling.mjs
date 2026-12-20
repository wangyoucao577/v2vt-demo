import assert from 'node:assert/strict'
import { observe } from './captions.mjs'

async function deliver(page, count) {
  await page.evaluate((n) => window.deliver(n), count)
  await page.waitForFunction((n) => document.querySelectorAll('.reader article').length === n, count)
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
  const page = await browser.newPage({
    viewport: { width: 1024, height: 700 },
    permissions: ['microphone'],
    serviceWorkers: 'block',
  })
  try {
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(7500)
    await page.route('**/*', mockRoute)
    await page.goto(url)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Start Translation').click()
    await page.getByText('Listening', { exact: true }).first().waitFor()
    let previous = 0
    for (const count of [8, 12, 18]) {
      await deliver(page, count)
      const state = await checkLatest(page, dir, 'F19-follow-' + count)
      assert.ok(state.scrollTop > previous)
      previous = state.scrollTop
    }
    await button('Stop Translation').click()
    await button('Start Translation').waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}
