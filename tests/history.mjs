import assert from 'node:assert/strict'
import { observe } from './captions.mjs'

// Only called in a fresh browser context with local service fixtures.
async function records(page) {
  return page.evaluate(async () => {
    const read = (req) =>
      new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
    const db = await read(indexedDB.open('tingyi-checks'))
    try {
      const tx = db.transaction(['runs', 'captions'])
      const [runs, rows] = await Promise.all(
        ['runs', 'captions'].map((key) => read(tx.objectStore(key).getAll())),
      )
      return {
        total: rows.length,
        items: runs.map((run) => ({
          start: run.started,
          end: run.ended,
          elapsed: run.elapsed,
          direction: [run.source, run.target],
          rows: rows
            .filter((r) => r.run === run.id)
            .sort((a, b) => a.order - b.order)
            .map((r) => ({
              seconds: Math.floor((r.firstAt - run.started) / 1000),
              pair: [r.original.text, r.translation.text],
            })),
        })),
      }
    } finally {
      db.close()
    }
  })
}

async function review(page, pairs, dir, name) {
  await page.setViewportSize({ width: 1320, height: 834 })
  await page.locator('.record').click()
  await page.locator('.history-top').waitFor()
  await page.getByLabel('Original', { exact: true }).check()
  const stored = await records(page)
  const rendered = await page.locator('.reader article').evaluateAll((rows) =>
    rows.map((row) => ({
      time: row.querySelector('time').textContent,
      pair: Array.from(row.querySelectorAll('p[data-final=true]'), (p) => p.textContent),
    })),
  )
  const direction = await page.locator('.lang span').allInnerTexts()
  const start = await page.locator('.history-top b').innerText()
  const end = await page.locator('.history-top small').innerText()
  await observe(page, dir, name, { stored, rendered, direction, start, end })
  assert.equal(stored.items.length, 1)
  const [item] = stored.items
  assert.ok(item.end > item.start && item.elapsed >= 2)
  assert.deepEqual(item.direction, ['en-US', 'zh-CN'])
  assert.deepEqual(direction, ['English (US)', 'Chinese (Simplified)'])
  const clock = (seconds) => new Date(seconds * 1000).toISOString().slice(11, 19)
  assert.ok(start.endsWith(' · ' + clock(item.elapsed)))
  assert.match(end, /\d+:\d\d/)
  assert.deepEqual(
    item.rows.map((row) => row.pair),
    pairs,
  )
  assert.deepEqual(
    rendered.map((row) => row.pair),
    pairs,
  )
  assert.deepEqual(
    rendered.map((row) => row.time),
    item.rows.map((row) => clock(row.seconds)),
  )
  assert.notEqual(rendered[0].time, rendered.at(-1).time)
  await page.locator('.history-top').getByRole('button', { name: 'Back', exact: true }).click()
  await page.locator('.history-top').waitFor({ state: 'detached' })
}

export async function checkHistory(page, pairs, dir) {
  const ctx = page.context()
  const url = page.url()
  await page.reload()
  await review(page, pairs, dir, 'F23-reloaded')
  await page.close()
  const tab = await ctx.newPage()
  await tab.goto(url)
  await review(tab, pairs, dir, 'F23-reopened')
  await checkDeletion(tab, dir)
  await checkClearDuringTranslation(tab, url)
}

async function checkClearDuringTranslation(page, url) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const clear = async (tab) => {
    await tab.locator('.toolbar').waitFor()
    const nav = tab.getByRole('navigation')
    if (!(await nav.isVisible())) await tab.getByRole('button', { name: 'Open menu', exact: true }).click()
    await nav.getByRole('button', { name: 'Clear all' }).click()
    await tab.locator('.record-dialog').getByRole('button', { name: 'Clear all' }).click()
  }
  await page.locator('.history-top').getByRole('button', { name: 'Back', exact: true }).click()
  await button('Start Translation').click()
  await page.locator('.status').filter({ hasText: 'Listening' }).waitFor()
  await page.evaluate(() => window.deliver(2))
  await page.locator('.reader article').nth(1).waitFor()
  // Clear all must never report success with just the old records deleted.
  assert.ok(await button('Clear all').isDisabled())
  assert.match(await button('Clear all').getAttribute('title'), /Finish the current translation/)
  await page.evaluate(() => window.deliver(4))
  await page.locator('.reader article').nth(3).waitFor()
  assert.equal((await records(page)).items.length, 2)
  assert.ok(await button('Clear all').isDisabled())

  // A failed final caption write keeps the record protected across tabs.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    window.allowWrites = () => { IDBObjectStore.prototype.put = put }
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'captions') throw new DOMException('Fixture', 'QuotaExceededError')
      return put.apply(this, args)
    }
    window.deliver(5)
  })
  await page.getByRole('alert').filter({ hasText: 'Text is not saved' }).waitFor()
  await button('Stop Translation').click()
  await button('Start Translation').waitFor()
  assert.ok(await button('Clear all').isDisabled())
  const peer = await page.context().newPage()
  await peer.goto(url)
  await clear(peer)
  await peer.locator('.record-dialog').getByRole('alert').filter({ hasText: 'Nothing was deleted' }).waitFor()
  await peer.close()
  await button('Retry saving').evaluate((el) => {
    window.allowWrites()
    el.click()
  })
  await page.getByRole('alert').waitFor({ state: 'hidden' })
  assert.equal((await records(page)).total, 8)
  await clear(page)
  await page.getByText('No history on this device').waitFor()
  assert.equal(await page.locator('.reader article').count(), 0)
  assert.equal(await page.evaluate(() => sessionStorage.getItem('tyLast')), null)
  await page.reload()
  await page.getByText('No history on this device').waitFor()
  assert.deepEqual(await records(page), { total: 0, items: [] })
}

async function checkDeletion(page, dir) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Start Translation').click()
  await page.locator('.status').filter({ hasText: 'Listening' }).waitFor()
  const expected = await page.evaluate(() => window.deliver(3))
  await page.waitForFunction(() => document.querySelectorAll('.reader article').length === 3)
  await button('Stop Translation').click()
  await button('Start Translation').waitFor()
  const list = page.locator('.record')
  await list.nth(1).click()
  await page.locator('.history-top').waitFor()
  assert.equal(await page.locator('.reader article').count(), 30)
  const before = await records(page)
  assert.equal(before.total, 33)
  assert.equal(before.items.length, 2)
  const keep = before.items.find((item) => item.rows.length === 3)
  assert.deepEqual(
    keep.rows.map((row) => row.pair),
    expected,
  )

  await button('Delete record').click()
  await button('Cancel').click()
  const cancelled = await records(page)
  await observe(page, dir, 'F24-cancelled', cancelled)
  assert.deepEqual(cancelled, before)
  assert.equal(await list.count(), 2)

  await button('Delete record').click()
  await button('Delete').click()
  await list.nth(1).waitFor({ state: 'detached' })
  for (const step of ['deleted', 'reloaded']) {
    if (step === 'reloaded') await page.reload()
    await list.waitFor()
    const remaining = await records(page)
    await observe(page, dir, 'F24-' + step, remaining)
    assert.deepEqual(remaining, { total: 3, items: [keep] })
  }
  await list.click()
  await page.locator('.history-top').waitFor()
  assert.equal(await page.locator('.reader article').count(), 3)
}
