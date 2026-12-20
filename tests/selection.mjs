import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

async function readDirection(page, dir, name) {
  const select = async (label) =>
    page.getByLabel(label).evaluate((node) => ({
      value: node.value,
      choices: Array.from(node.options, (option) => option.value),
    }))
  const state = {
    source: await select('Source language'),
    target: await select('Target language'),
    labels: await page.locator('.direction .lang span').allInnerTexts(),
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
