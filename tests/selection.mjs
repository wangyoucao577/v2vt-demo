import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function chooseLanguage(page, side, code, query = code) {
  await page.getByRole('button', { name: side, exact: true }).click()
  const picker = page.locator('.language-picker')
  await picker.getByRole('searchbox').fill(query)
  await picker.locator('button[value="' + code + '"]').click()
  await picker.waitFor({ state: 'detached' })
}

export async function readDirection(page, dir, name) {
  const state = {
    source: { value: await page.getByLabel('Source language').getAttribute('value') },
    target: { value: await page.getByLabel('Target language').getAttribute('value') },
    labels: await page.locator('.direction .lang span').allInnerTexts(),
    interface: await page.locator('html').getAttribute('lang'),
    saved: await page.evaluate(() =>
      ['source', 'target'].map((key) => localStorage.getItem('tingyi.' + key)),
    ),
  }
  if (dir) {
    await page.screenshot({ path: join(dir, name + '.png') })
    await writeFile(join(dir, name + '.json'), JSON.stringify(state, null, 2), { mode: 0o600 })
  }
  return state
}

export async function checkSource(page, dir) {
  const initial = await readDirection(page, dir, 'F09-default')
  assert.equal(initial.source.value, 'en-US')
  const picker = page.locator('.language-picker')
  await page.getByLabel('Source language').click()
  assert.equal(await picker.locator('button[value]').count(), 148)
  await picker.getByRole('searchbox').fill('no-such-language')
  await picker.getByText('No matching languages').waitFor()
  await page.keyboard.press('Escape')
  for (const [source, target, query] of [
    ['zh-CN', 'en-US', '普通话'],
    ['ja-JP', 'en-US', 'Japanese'],
    ['zh-CN-shandong', 'en-US', '山东'],
    ['auto', 'en-US', '自动'],
  ]) {
    await chooseLanguage(page, 'Source language', source, query)
    const state = await readDirection(page, dir, 'F09-' + source)
    assert.equal(state.source.value, source)
    assert.equal(state.target.value, target)
    assert.deepEqual(state.saved, [source, target])
  }
  await page.getByLabel('Source language').click()
  await picker.getByText('Recently used').waitFor()
  await page.keyboard.press('Escape')
  assert.ok(await page.getByRole('button', { name: 'Swap languages' }).isDisabled())
  await chooseLanguage(page, 'Source language', 'en-US')
  assert.equal(await page.getByLabel('Target language').getAttribute('value'), 'zh-CN')
}

export async function checkTarget(page, dir) {
  await page.getByLabel('Target language').click()
  const picker = page.locator('.language-picker')
  assert.equal(await picker.locator('button[value]').count(), 147)
  assert.equal(await picker.locator('button[value=auto]').count(), 0)
  assert.ok(await picker.locator('button[value="en-US"]').isDisabled())
  await page.keyboard.press('Escape')
  await chooseLanguage(page, 'Target language', 'ko-KR', '韩语')
  const swap = page.getByRole('button', { name: 'Swap languages' })
  await swap.click()
  assert.deepEqual((await readDirection(page)).saved, ['ko-KR', 'en-US'])
  await swap.click()
  for (const [code, label] of [
    ['ja-JP', 'Japanese'],
    ['zh-CN', 'Chinese (Simplified)'],
  ]) {
    await chooseLanguage(page, 'Target language', code)
    const state = await readDirection(page, dir, 'F11-selected-' + code)
    assert.equal(state.source.value, 'en-US')
    assert.equal(state.target.value, code)
    assert.equal(state.labels[1], label)
  }
}
