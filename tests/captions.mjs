import assert from 'node:assert/strict'
import { openSettings } from './interface-language.mjs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function observe(page, dir, name, data) {
  if (!dir) return
  await page.screenshot({ path: join(dir, name + '.png') })
  await writeFile(join(dir, name + '.json'), JSON.stringify(data, null, 2), { mode: 0o600 })
}

export async function checkQuietAutoSave(browser, url, mockRoute) {
  const page = await browser.newPage({ permissions: ['microphone'], serviceWorkers: 'block' })
  try {
    page.setDefaultTimeout(7000)
    await page.route('**/*', mockRoute)
    await page.goto(url)
    const button = (name) => page.getByRole('button', { name, exact: true }).first()
    await button('Start Translation').click()
    await page.locator('.status').filter({ hasText: 'Listening' }).waitFor()
    const hint = page.locator('.run-state small')
    await page.evaluate(() => {
      const state = document.querySelector('.run-state')
      window.saveHintShown = false
      const observer = new MutationObserver(() => {
        if (state.querySelector('small')) window.saveHintShown = true
      })
      observer.observe(state, { childList: true, subtree: true })
      window.finishObserving = () => {
        observer.disconnect()
        return window.saveHintShown
      }
      window.deliver(2)
    })
    await page.waitForFunction(
      () => Number(document.querySelector('[data-stat=commits]')?.textContent) > 0,
    )
    assert.equal(await page.evaluate(() => window.finishObserving()), false)
    assert.equal(await hint.count(), 0)

    // Fail only the fixture's caption writes. Restore them when the retry button is pressed.
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'captions') throw new DOMException('Fixture', 'QuotaExceededError')
        return put.apply(this, args)
      }
      document.addEventListener(
        'click',
        () => {
          IDBObjectStore.prototype.put = put
        },
        { once: true, capture: true },
      )
      window.deliver(3)
    })
    await page.getByRole('alert').filter({ hasText: 'Text is not saved' }).waitFor()
    assert.equal(await hint.innerText(), 'Not saved')
    await button('Retry saving').click()
    await hint.waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.querySelector('[data-stat=unsaved]')?.textContent === '0')
    await button('Stop Translation').click()
    await button('Start Translation').waitFor()
    assert.equal(await hint.count(), 0)
    await page.reload()
    await page.waitForFunction(() => document.querySelectorAll('.reader article').length === 3)
    assert.equal(await hint.count(), 0)
  } finally {
    await page.close()
  }
}

export async function checkBilingual(page, dir) {
  // Re-deliver the same turns, including provisional originals and duplicate final translations.
  const pairs = await page.evaluate(() => window.deliver(9))
  assert.equal(pairs.length, 9)
  const expected = pairs.map(([original, translation], index) => ({
    order: String(index),
    parts: [
      ['original', 'en-US', 'true', original],
      ['translation', 'zh-CN', 'true', translation],
    ],
  }))
  const desktop = page.viewportSize()
  for (const viewport of [{ width: 390, height: 844 }, desktop]) {
    await page.setViewportSize(viewport)
    const rows = page.locator('.reader article')
    const geometry = []
    for (const row of [rows.first(), rows.last()]) {
      await row.scrollIntoViewIfNeeded()
      const top = await row.locator('[data-side=original]').boundingBox()
      const bottom = await row.locator('[data-side=translation]').boundingBox()
      assert.ok(top?.height > 0 && bottom?.height > 0 && top.y + top.height <= bottom.y)
      geometry.push({ top, bottom })
    }
    const actual = await rows.evaluateAll((nodes) =>
      nodes.map((node) => ({
        order: node.dataset.row,
        parts: Array.from(node.querySelectorAll('p'), (p) => [
          p.dataset.side,
          p.lang,
          p.dataset.final,
          p.textContent,
        ]),
      })),
    )
    await observe(page, dir, 'F17-' + viewport.width, { viewport, pairs, actual, geometry })
    assert.deepEqual(actual, expected)
  }
}

export async function checkDisplay(page, dir) {
  const original = page.getByLabel('Original', { exact: true })
  const translation = page.getByLabel('Translation', { exact: true })
  async function check(name, left, right, count) {
    const state = {
      switches: [await original.isChecked(), await translation.isChecked()],
      originals: await page.locator('[data-side=original]').allTextContents(),
      translations: await page.locator('[data-side=translation]').allTextContents(),
      hint: await page.locator('.empty p').allInnerTexts(),
    }
    await observe(page, dir, 'F16-' + name, state)
    assert.deepEqual(state.switches, [left, right])
    assert.equal(state.originals.length, left ? count : 0)
    assert.equal(state.translations.length, right ? count : 0)
    return state
  }
  await check('default', true, true, 4)
  await original.uncheck()
  await check('translation', false, true, 4)
  await original.check()
  const both = await check('both', true, true, 4)
  await translation.uncheck()
  await check('original', true, false, 4)
  await original.uncheck()
  await page.evaluate(() => window.deliver(9))
  const hidden = await check('hidden', false, false, 0)
  assert.deepEqual(hidden.hint, ['Listening and saving text on this device.'])
  // Inspect the isolated fixture database before either display switch is re-enabled.
  const saved = await page.waitForFunction(async () => {
    const read = (req) =>
      new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
    const db = await read(indexedDB.open('tingyi-checks'))
    try {
      const rows = await read(db.transaction('captions').objectStore('captions').getAll())
      if (rows.length !== 9 || !rows.every((r) => r.original?.final && r.translation?.final))
        return false
      return rows.sort((a, b) => a.order - b.order).map((r) => [r.original.text, r.translation.text])
    } finally {
      db.close()
    }
  })
  const pairs = await saved.jsonValue()
  await observe(page, dir, 'F16-saved-hidden', pairs)
  await translation.check()
  await original.check()
  const restored = await check('restored', true, true, 9)
  assert.deepEqual(restored.originals.slice(0, 4), both.originals)
  assert.deepEqual(restored.translations.slice(0, 4), both.translations)
  assert.deepEqual(
    restored.originals.map((text, i) => [text, restored.translations[i]]),
    pairs,
  )
}

export async function checkSizes(page, dir) {
  const desktop = page.viewportSize()
  const select = page.getByLabel('Text size')
  assert.equal(await select.inputValue(), '0')
  assert.equal(await page.locator('.reader.size0').count(), 1)
  for (const viewport of [{ width: 390, height: 844 }, desktop]) {
    await page.setViewportSize(viewport)
    const samples = []
    for (const option of ['-3', '-2', '-1', '0', '1', '2', '3', '4', '1']) {
      await select.selectOption(option)
      const last = page.locator('article').last()
      await last.scrollIntoViewIfNeeded()
      const sample = await last.evaluate((row) => {
        const size = (side) =>
          parseFloat(getComputedStyle(row.querySelector('[data-side=' + side + ']')).fontSize)
        const reader = row.closest('.reader')
        return {
          original: size('original'),
          translation: size('translation'),
          count: reader.querySelectorAll('article').length,
          overflow: reader.scrollWidth - reader.clientWidth,
        }
      })
      assert.equal(sample.count, 9)
      assert.equal(sample.overflow, 0)
      samples.push(sample)
      if (option === '4' || option === '-3')
        await observe(page, dir, 'F18-' + option + '-' + viewport.width, sample)
    }
    await observe(page, dir, 'F18-sizes-' + viewport.width, samples)
    for (const field of ['original', 'translation']) {
      const sizes = samples.map((s) => s[field])
      const restored = sizes.pop()
      assert.equal(restored, sizes[4])
      assert.ok(sizes.every((value, i) => value > (sizes[i - 1] ?? 0)))
    }
  }
  // Changing the interface font should not change caption sizes or their contents.
  const caption = page.locator('article [data-side=translation]').last()
  const read = () =>
    caption.evaluate((node) => ({
      text: node.textContent,
      size: getComputedStyle(node).fontSize,
    }))
  const baseline = await read()
  const dialog = await openSettings(page)
  const sizes = []
  for (const scale of ['75', '125', '100']) {
    await dialog.getByLabel('Interface text size', { exact: true }).selectOption(scale)
    sizes.push(await dialog.locator('h2').evaluate((el) => parseFloat(getComputedStyle(el).fontSize)))
    assert.deepEqual(await read(), baseline)
  }
  assert.ok(sizes[0] < sizes[2] && sizes[2] < sizes[1])
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: 'Hide sidebar' }).click()
  assert.deepEqual(await read(), baseline)
  await page.getByRole('button', { name: 'Show sidebar' }).click()
  assert.deepEqual(await read(), baseline)
}
