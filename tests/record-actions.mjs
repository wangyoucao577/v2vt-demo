import { changeLanguage } from './interface-language.mjs'
import assert from 'node:assert/strict'

// This fixture is only used in a fresh, isolated browser context.
async function seed(page) {
  await page.waitForFunction(async () =>
    (await indexedDB.databases()).some((d) => d.name === 'tingyi-checks'),
  )
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('tingyi-checks')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const tx = db.transaction(['runs', 'captions'], 'readwrite')
    for (let i = 0; i < 12; i++) {
      const id = 'sample-' + i
      const started = Date.UTC(2026, 2, 20, 16 - i)
      const run = { id, started, source: 'en-US', target: 'zh-CN', gaps: [], elapsed: 53 }
      if (i === 0) run.engine = 'stt'
      if (i !== 2) run.ended = started + 53000
      if (i === 3) run.stop = 'pending'
      tx.objectStore('runs').put(run)
      tx.objectStore('captions').put({
        id,
        run: id,
        key: id,
        order: i,
        original: { text: 'Sample ' + i, final: true },
        translation: { text: '示例 ' + i, final: true },
      })
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error)
    })
    db.close()
  })
  await page.reload()
  await page.locator('.rail .record').last().waitFor({ state: 'attached' })
}

async function stored(page) {
  return page.evaluate(async () => {
    const get = (req) =>
      new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
    const db = await get(indexedDB.open('tingyi-checks'))
    const tx = db.transaction(['runs', 'captions'])
    const [runs, rows] = await Promise.all(
      ['runs', 'captions'].map((key) => get(tx.objectStore(key).getAll())),
    )
    db.close()
    return { runs, rows }
  })
}

export async function checkRecordActions(browser, origin, mockRoute) {
  const ctx = await browser.newContext({
    serviceWorkers: 'block',
    hasTouch: true,
    viewport: { width: 1320, height: 834 },
  })
  const unexpected = []
  await ctx.routeWebSocket('**/*', (socket) => socket.close())
  await ctx.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (
      url.origin === origin &&
      (url.pathname === '/' || url.pathname === '/api/config' || url.pathname.startsWith('/assets/'))
    )
      return mockRoute(route)
    unexpected.push('network')
    return route.abort()
  })
  ctx.setDefaultTimeout(6000)
  const page = await ctx.newPage()
  const list = page.getByRole('navigation')
  const more = list.locator('.record-more')
  const dialog = page.locator('dialog')
  const item = (name) => page.getByRole('menuitem', { name, exact: true })
  const button = (name) => dialog.getByRole('button', { name, exact: true })
  const title = 'Design review · 方案讨论'
  try {
    await page.goto(origin)
    assert.ok(await list.getByRole('button', { name: 'Clear all' }).isDisabled())
    await seed(page)
    const before = await stored(page)
    await more.first().click()
    await page.keyboard.press('ArrowDown')
    assert.ok(await item('Delete').evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Escape')
    assert.ok(await more.first().evaluate((el) => el === document.activeElement))
    await more.first().click()
    await item('Rename').click()
    const input = dialog.getByRole('textbox')
    await input.fill('   ')
    assert.ok(await button('Save').isDisabled())
    await input.fill('  ' + title + '  ')
    await input.press('Enter')
    await list.getByText(title, { exact: true }).waitFor()
    assert.equal(await page.locator('.history-top').count(), 0)
    const expected = structuredClone(before)
    expected.runs.find((r) => r.id === 'sample-0').title = title
    assert.deepEqual(await stored(page), expected)
    await page.reload()
    await list.getByText(title, { exact: true }).waitFor()
    for (const width of [1100, 1366]) {
      await page.setViewportSize({ width, height: 768 })
      assert.ok(
        await list
          .locator('.record-row')
          .first()
          .evaluate((row) => {
            const title = row.querySelector('strong').getBoundingClientRect()
            const more = row.querySelector('.record-more').getBoundingClientRect()
            const details = row.querySelector('small').getBoundingClientRect()
            return (
              more.width >= 44 &&
              more.height >= 44 &&
              title.right <= more.left &&
              details.top >= more.bottom &&
              details.right > more.left &&
              row.scrollWidth <= row.clientWidth
            )
          }),
      )
    }
    for (const index of [2, 3]) {
      await more.nth(index).click()
      assert.ok(await item('Delete').isDisabled())
      await page.keyboard.press('Escape')
    }

    // Keep a different record open. A stale confirmation must not delete a newly renamed item.
    await list.locator('.record').nth(1).click()
    await page.getByText('Sample 1', { exact: true }).waitFor()
    await more.first().click()
    await item('Delete').click()
    await dialog.getByText(title, { exact: true }).waitFor()
    const other = await ctx.newPage()
    await other.goto(origin)
    await other.getByRole('navigation').locator('.record-more').first().click()
    await other.getByRole('menuitem', { name: 'Rename' }).click()
    const replacement = 'Updated name'
    await other.getByRole('textbox').fill(replacement)
    await other.getByRole('button', { name: 'Save', exact: true }).click()
    await other.getByRole('navigation').getByText(replacement, { exact: true }).waitFor()
    await other.close()
    await button('Delete').click()
    await dialog.getByRole('alert').waitFor()
    await button('Cancel').click()
    await list.getByText(replacement, { exact: true }).waitFor()
    expected.runs.find((r) => r.id === 'sample-0').title = replacement
    assert.deepEqual(await stored(page), expected)
    await more.first().click()
    await item('Delete').click()
    await button('Delete').click()
    await dialog.waitFor({ state: 'hidden' })
    await page.getByText('Sample 1', { exact: true }).waitFor()
    expected.runs = expected.runs.filter((r) => r.id !== 'sample-0')
    expected.rows = expected.rows.filter((r) => r.run !== 'sample-0')
    assert.deepEqual(await stored(page), expected)

    // The history drawer must survive an edit, cancellation and deletion at the scroll boundary.
    await page.setViewportSize({ width: 320, height: 568 })
    await changeLanguage(page, 'zh-CN')
    await page.getByRole('button', { name: '打开菜单' }).tap()
    await more.last().tap()
    await item('重命名').tap()
    const longName = '历史记录'.repeat(30)
    await input.fill(longName)
    await button('保存').tap()
    await list.getByText(longName, { exact: true }).waitFor()
    assert.ok(await list.locator('.records').evaluate((el) => el.scrollWidth <= el.clientWidth))
    await more.last().tap()
    await item('删除').tap()
    await dialog.getByText(longName, { exact: true }).waitFor()
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await page.keyboard.press('Escape')
    await list.getByText(longName, { exact: true }).waitFor()
    await more.last().tap()
    await item('删除').tap()
    await button('删除').tap()
    await dialog.waitFor({ state: 'hidden' })
    await list.waitFor()
    await page.reload()
    expected.runs = expected.runs.filter((r) => r.id !== 'sample-11')
    expected.rows = expected.rows.filter((r) => r.run !== 'sample-11')
    assert.deepEqual(await stored(page), expected)
    await checkClearAll(page, origin, expected)
    assert.deepEqual(unexpected, [])
  } finally {
    await ctx.close()
  }
}

async function checkClearAll(page, origin, before) {
  const nav = page.getByRole('navigation')
  const dialog = page.locator('.record-dialog')
  const button = (parent, name) => parent.getByRole('button', { name, exact: true })
  const show = () => button(nav, 'Clear all').click()
  const confirm = () => button(dialog, 'Clear all').click()
  const cancel = () => button(dialog, 'Cancel').click()
  await button(page, '打开菜单').tap()
  await button(nav, '清空全部').tap()
  await dialog.getByText(/永久删除.*8 条/).waitFor()
  await dialog.getByText(/保留 2 条/).waitFor()
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await page.keyboard.press('Escape')
  await button(nav, '关闭').tap()
  assert.deepEqual(await stored(page), before)

  await page.setViewportSize({ width: 1320, height: 834 })
  await changeLanguage(page, 'en-US')
  await nav.locator('.record').first().click()
  await page.getByText('Sample 1', { exact: true }).waitFor()
  const peer = await page.context().newPage()
  await peer.goto(origin)
  await show()
  await dialog.getByText(/8 records and their captions/).waitFor()
  await peer.locator('.rail .record-more').last().click()
  await peer.getByRole('menuitem', { name: 'Rename' }).click()
  await peer.getByRole('textbox').fill('Newer title')
  await button(peer, 'Save').click()
  await peer.getByText('Newer title', { exact: true }).waitFor()
  await confirm()
  await dialog.getByRole('alert').filter({ hasText: 'Nothing was deleted' }).waitFor()
  await cancel()
  before.runs.find((r) => r.id === 'sample-10').title = 'Newer title'
  assert.deepEqual(await stored(page), before)

  // Force a failure after the first record and its captions have been queued.
  await page.evaluate(() => {
    const remove = IDBObjectStore.prototype.delete
    let writes = 0
    IDBObjectStore.prototype.delete = function (key) {
      if (this.name === 'runs' && ++writes === 2) {
        IDBObjectStore.prototype.delete = remove
        throw new DOMException('Fixture', 'AbortError')
      }
      return remove.call(this, key)
    }
  })
  await show()
  await confirm()
  await dialog.getByRole('alert').waitFor()
  await cancel()
  assert.deepEqual(await stored(page), before)

  // A later history entry is outside the confirmed set, including its captions.
  await peer.locator('.rail .record').first().click()
  await peer.getByText('Sample 1', { exact: true }).waitFor()
  await show()
  await peer.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('tingyi-checks')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const tx = db.transaction(['runs', 'captions'], 'readwrite')
    tx.objectStore('runs').put({
      id: 'late', source: 'en-US', target: 'zh-CN', title: 'Later record',
      started: Date.now() - 1000, ended: Date.now(), gaps: [],
    })
    tx.objectStore('captions').put({ id: 'late-caption', run: 'late', key: 'late', order: 1 })
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error)
    })
    db.close()
  })
  const snapshot = await stored(page)
  await confirm()
  await dialog.waitFor({ state: 'hidden' })
  for (const tab of [page, peer]) {
    await tab.locator('.history-top').waitFor({ state: 'detached' })
    await tab.getByText('Later record', { exact: true }).waitFor()
    assert.equal(await tab.locator('.rail .record').count(), 3)
  }
  await peer.close()
  const keep = ['sample-2', 'sample-3', 'late']
  assert.deepEqual(await stored(page), {
    runs: snapshot.runs.filter((r) => keep.includes(r.id)),
    rows: snapshot.rows.filter((r) => keep.includes(r.run)),
  })
  await changeLanguage(page, 'zh-CN')
  await page.setViewportSize({ width: 320, height: 568 })
  await button(page, '打开菜单').tap()
  await button(nav, '清空全部').tap()
  await dialog.getByText(/永久删除.*1 条/).waitFor()
  await button(dialog, '清空全部').tap()
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await button(nav, '清空全部').isDisabled())
  await page.reload()
  await button(page, '打开菜单').tap()
  await nav.locator('.record').nth(1).waitFor()
  assert.equal(await nav.locator('.record').count(), 2)
  assert.deepEqual(await stored(page), {
    runs: before.runs.filter((r) => keep.includes(r.id)),
    rows: before.rows.filter((r) => keep.includes(r.run)),
  })
}
