import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function readDirection(page, dir, name) {
  const select = async (label) =>
    page.getByLabel(label).evaluate((node) => ({
      value: node.value,
      choices: Array.from(node.options, (option) => option.value),
    }))
  const state = {
    source: await select('Source language'),
    target: await select('Target language'),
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
  assert.deepEqual(initial.source.choices.sort(), ['auto', 'en-US', 'ja-JP', 'zh-CN'])
  for (const [source, target, label] of [
    ['ja-JP', 'zh-CN', 'Japanese'],
    ['zh-CN', 'en-US', 'Chinese (Simplified)'],
    ['auto', 'zh-CN', 'Auto'],
    ['en-US', 'zh-CN', 'English (US)'],
  ]) {
    await page.getByLabel('Source language').selectOption(source)
    const state = await readDirection(page, dir, 'F09-' + source)
    assert.equal(state.source.value, source)
    assert.equal(state.labels[0], label)
    assert.equal(state.target.value, target)
    assert.ok(state.target.choices.includes(target))
  }
}

export async function checkTarget(page, dir) {
  const target = page.getByLabel('Target language')
  for (const [source, choices] of [
    ['zh-CN', ['en-US']],
    ['ja-JP', ['zh-CN']],
    ['auto', ['zh-CN']],
    ['en-US', ['zh-CN', 'ja-JP']],
  ]) {
    await page.getByLabel('Source language').selectOption(source)
    const state = await readDirection(page, dir, 'F11-options-' + source)
    assert.deepEqual(state.target.choices, choices)
    assert.ok(choices.includes(state.target.value))
  }
  for (const [code, label] of [
    ['ja-JP', 'Japanese'],
    ['zh-CN', 'Chinese (Simplified)'],
  ]) {
    await target.selectOption(code)
    const state = await readDirection(page, dir, 'F11-selected-' + code)
    assert.equal(state.source.value, 'en-US')
    assert.equal(state.target.value, code)
    assert.equal(state.labels[1], label)
  }
}
