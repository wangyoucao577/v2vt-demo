import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function observe(page, dir, name, data) {
  if (!dir) return
  await page.screenshot({ path: join(dir, name + '.png') })
  await writeFile(join(dir, name + '.json'), JSON.stringify(data, null, 2), { mode: 0o600 })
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
  await check('default', false, true, 4)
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
      if (rows.length !== 9 || !rows.every((r) => r.original?.final && r.translation?.final)) return false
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
