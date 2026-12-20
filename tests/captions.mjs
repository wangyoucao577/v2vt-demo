import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function observe(page, dir, name, data) {
  if (!dir) return
  await page.screenshot({ path: join(dir, name + '.png') })
  await writeFile(join(dir, name + '.json'), JSON.stringify(data, null, 2), { mode: 0o600 })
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
