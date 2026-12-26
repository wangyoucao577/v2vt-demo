import assert from 'node:assert/strict'
import { observe } from './captions.mjs'
import { changeLanguage } from './interface-language.mjs'

async function geometry(page) {
  return page.locator('.reader').evaluate(async (reader) => {
    // Rows outside the viewport are laid out lazily, including after a layout change.
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame)
    const rows = [...reader.querySelectorAll('article')]
    const top = reader.getBoundingClientRect().top
    const first = rows.find((row) => row.getBoundingClientRect().bottom > top)
    const last = rows.at(-1)
    const rect = (node) => {
      if (!node) return null
      const { x, y, width, height } = node.getBoundingClientRect()
      return { x, y, width, height }
    }
    return {
      count: rows.length,
      first: first.dataset.row,
      offset: first.getBoundingClientRect().top - top,
      distance: reader.scrollHeight - reader.scrollTop - reader.clientHeight,
      overflow: reader.scrollWidth - reader.clientWidth,
      last: rect(last),
      previous: rect(rows.at(-2)),
      original: rect(last.querySelector('[data-side=original]')),
      translation: rect(last.querySelector('[data-side=translation]')),
    }
  })
}

export async function checkCaptionLayout(browser, url, mockRoute, dir) {
  const desktop = { width: 1440, height: 900 }
  const page = await browser.newPage({
    viewport: desktop,
    permissions: ['microphone'],
    serviceWorkers: 'block',
  })
  const errors = []
  const button = (name) => page.getByRole('button', { name, exact: true })
  const side = button('Side by side')
  const stacked = button('Stacked')
  const original = page.getByLabel('Original', { exact: true })
  const translation = page.getByLabel('Translation', { exact: true })
  const send = async (...args) => {
    await page.evaluate((data) => window.sendCaption(...data), args)
    await page.locator('.reader article').last().getByText(args[2], { exact: true }).waitFor()
    return geometry(page)
  }
  const checkStacked = async (id, name) => {
    const results = []
    for (const sourceFirst of [true, false]) {
      const side = sourceFirst ? 'original' : 'translation'
      const first = await send(id, sourceFirst, sourceFirst ? 'Ready?' : '好了。')
      const pair = await send(id++, !sourceFirst, sourceFirst ? '准备好了吗？' : 'Ready.')
      assert.ok(pair.original.y + pair.original.height <= pair.translation.y)
      for (const part of ['previous', 'last', side]) {
        assert.ok(Math.abs(first[part].y - pair[part].y) <= 1)
        assert.ok(Math.abs(first[part].height - pair[part].height) <= 1)
      }
      assert.ok(Math.abs(pair.distance) <= 1)
      results.push({ first, pair })
    }
    await observe(page, dir, name, results)
  }
  try {
    page.setDefaultTimeout(7500)
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/*', mockRoute)
    await page.goto(url)
    assert.equal(await stacked.getAttribute('aria-pressed'), 'true')
    await button('Start Translation').click()
    await page.waitForFunction(() => typeof window.sendCaption === 'function')
    await page.evaluate(() => {
      for (let i = 0; i < 48; i++) {
        window.sendCaption(i, true, 'Question ' + (i + 1) + '?')
        window.sendCaption(i, false, '问题 ' + (i + 1) + '？')
      }
    })
    await page.locator('.reader article').nth(47).waitFor()
    const before = await geometry(page)
    assert.ok(before.original.y + before.original.height <= before.translation.y)
    await side.click()
    const columns = await geometry(page)
    assert.equal(columns.count, before.count)
    assert.ok(columns.original.x + columns.original.width < columns.translation.x)
    assert.equal(columns.original.y, columns.translation.y)
    const textWidth = columns.original.width + columns.translation.width
    assert.ok(Math.abs(columns.original.width / textWidth - 0.45) < 0.01)
    assert.ok(columns.last.height < before.last.height)
    assert.ok(Math.abs(columns.distance) <= 1)

    // A late counterpart must fill the reserved cell without moving earlier short sentences.
    const draft = await send(48, true, 'How', false)
    assert.equal(draft.translation, null)
    const left = await send(48, true, 'How many?')
    const paired = await send(48, false, '多少箱？')
    assert.deepEqual(left.original, paired.original)
    assert.deepEqual(draft.last, paired.last)
    const right = await send(49, false, '十五箱。')
    assert.equal(right.original, null)
    assert.equal(right.translation.x, paired.translation.x)
    const completed = await send(49, true, 'Fifteen.')
    assert.deepEqual(right.translation, completed.translation)
    assert.deepEqual(right.last, completed.last)
    assert.equal(completed.count, 50)
    await observe(page, dir, 'F17-columns', { before, columns, draft, left, paired, right, completed })

    const last = page.locator('.reader article').last()
    assert.equal(await page.locator('.reader article time').count(), 0)
    assert.equal(completed.original.x, completed.last.x)
    assert.equal(await last.locator('div').evaluate((el) => getComputedStyle(el).borderTopWidth), '0px')
    await last.hover()
    assert.equal(await page.locator('.reader article time').count(), 0)
    assert.deepEqual((await geometry(page)).last, completed.last)
    await stacked.click()
    await checkStacked(50, 'F17-stacked')
    await side.click()

    for (const toggle of [original, translation]) {
      await toggle.uncheck()
      assert.ok(await side.isDisabled())
      const one = await geometry(page)
      assert.ok((one.original || one.translation).width > textWidth)
      await toggle.check()
      assert.equal(await side.getAttribute('aria-pressed'), 'true')
    }
    await page.getByLabel('Text size', { exact: true }).selectOption('4')
    assert.ok(await side.isDisabled())
    assert.equal(await stacked.getAttribute('aria-pressed'), 'true')
    await page.getByLabel('Text size', { exact: true }).selectOption('0')
    const separator = page.getByRole('separator', { name: 'Resize sidebar' })
    await separator.press('End')
    // Without a live time gutter the narrowest desktop still fits at 85%.
    assert.equal((await geometry(page)).overflow, 0)
    assert.equal(await side.getAttribute('aria-pressed'), 'true')
    await page.getByLabel('Text size', { exact: true }).selectOption('3')
    await page.locator('.caption-layout button:disabled').waitFor()
    await separator.press('Enter')
    await page.locator('.reader.columns').waitFor()
    await page.getByLabel('Text size', { exact: true }).selectOption('0')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('.reader.columns').waitFor({ state: 'detached' })
    const phone = await geometry(page)
    assert.ok(phone.original.y + phone.original.height <= phone.translation.y)
    assert.equal(phone.overflow, 0)
    await checkStacked(52, 'F17-narrow')
    await page.setViewportSize(desktop)
    await page.locator('.reader.columns').waitFor()
    await changeLanguage(page, 'zh-CN')
    assert.equal(await button('左右').getAttribute('aria-pressed'), 'true')
    await changeLanguage(page, 'en-US')

    await page.locator('.reader').hover()
    await page.mouse.wheel(0, -1400)
    await button('Back to latest').waitFor()
    const paused = await geometry(page)
    for (const mode of [stacked, side]) {
      await mode.click()
      const reading = await geometry(page)
      assert.equal(reading.first, paused.first)
      assert.ok(Math.abs(reading.offset - paused.offset) <= 1)
    }
    await button('Back to latest').click()
    const long = await send(54, true, 'A long uninterrupted line '.repeat(12).trim())
    assert.ok(long.original.height > completed.original.height)
    assert.equal(long.overflow, 0)
    await button('Stop Translation').click()
    await button('Start Translation').waitFor()
    await page.reload()
    await page.locator('.record').click()
    await page.locator('.history-top').waitFor()
    await page.locator('.reader.columns').waitFor()
    const warning = page.locator('article').last().getByText('Incomplete')
    await warning.scrollIntoViewIfNeeded()
    const history = await geometry(page)
    assert.equal(history.count, 55)
    assert.equal(await page.locator('article time').count(), history.count)
    assert.ok(await page.locator('article time').last().isVisible())
    assert.equal(history.original.x, completed.original.x + 110)
    assert.ok((await warning.boundingBox()).y >= history.original.y + history.original.height)
    await observe(page, dir, 'F17-history', { phone, paused, long, history })
    await stacked.click()
    await page.reload()
    assert.equal(await stacked.getAttribute('aria-pressed'), 'true')
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}

export async function checkParagraphs(browser, url, mockRoute, dir) {
  const page = await browser.newPage({ permissions: ['microphone'], serviceWorkers: 'block' })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const lines = page.locator('.reader article')
  try {
    page.setDefaultTimeout(7500)
    await page.route('**/*', mockRoute)
    await page.goto(url)
    await button('Start Translation').click()
    await page.waitForFunction(() => !!window.sendCaption)
    await page.getByLabel('Live caption grouping').selectOption('short')
    const pairs = [
      ['Actually,', '其实，'],
      ['we need more time.', '我们需要更多时间。'],
      ['Two weeks.', '两周。'],
      ['Is that enough?', '够吗？'],
      ['Yes.', '够了。'],
    ]
    await page.evaluate((data) => {
      window.sendCaption(0, true, data[0][0])
      window.sendCaption(0, false, data[0][1])
      window.sendCaption(1, true, 'we need', false)
    }, pairs)
    await lines.first().getByText('we need', { exact: true }).waitFor()
    assert.equal(await lines.count(), 1)
    assert.equal(await lines.locator('time').count(), 0)
    await page.evaluate((data) => {
      for (let i = 1; i < data.length; i++) {
        window.sendCaption(i, false, data[i][1])
        window.sendCaption(i, true, data[i][0])
        window.sendCaption(i, true, data[i][0])
      }
    }, pairs)
    await page.getByText('够了。', { exact: true }).waitFor()
    for (const mode of ['Stacked', 'Side by side']) {
      await button(mode).click()
      assert.equal(await lines.count(), 3)
      assert.equal(
        await lines.first().locator('.minor').textContent(),
        'Actually, we need more time. Two weeks.',
      )
      assert.equal(
        await lines.first().locator('.translation').textContent(),
        '其实，我们需要更多时间。两周。',
      )
      for (const [i, side] of ['original', 'translation'].entries()) {
        const actual = await lines
          .locator('[data-side=' + side + ']')
          .evaluateAll((parts) => parts.map((p) => [Number(p.dataset.row), p.dataset.final, p.textContent]))
        assert.deepEqual(
          actual,
          pairs.map((pair, row) => [row, 'true', pair[i]]),
        )
      }
      await observe(page, dir, 'F17-paragraph-' + mode.replaceAll(' ', '-'), { pairs, mode })
    }
    await page.evaluate(() => window.setLinkState('SUSPENDED'))
    await page.getByRole('alert').filter({ hasText: 'RTM captions disconnected' }).waitFor()
    await page.evaluate(() => window.setLinkState('CONNECTED'))
    await page.locator('.gap').waitFor()
    await page.evaluate(() => {
      window.sendCaption(5, true, 'Thanks.')
      window.sendCaption(5, false, '谢谢。')
    })
    await lines.nth(3).getByText('谢谢。').waitFor()
    await button('Stop Translation').click()
    await button('Start Translation').waitFor()
    await page.reload()
    await page.locator('.record').click()
    await page.locator('.history-top').waitFor()
    assert.equal(await lines.locator('time').count(), 6)
    const saved = await lines.evaluateAll((rows) =>
      rows.map((el) => [...el.querySelectorAll('p')].map((p) => p.textContent)),
    )
    assert.deepEqual(saved, [...pairs, ['Thanks.', '谢谢。']])
  } finally {
    await page.close()
  }
}

export async function checkStableParagraphs(browser, url, mockRoute, dir) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    permissions: ['microphone'],
    serviceWorkers: 'block',
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const send = async (...events) => {
    await page.evaluate((events) => {
      for (const event of events) window.sendCaption(...event)
    }, events)
    await page.evaluate(async () => {
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
    })
  }
  const locate = (id, side) =>
    page.locator('p[data-row="' + id + '"][data-side="' + side + '"]').evaluate((p) => {
      const range = new Range()
      range.setStart(p.firstChild, 0)
      range.setEnd(p.firstChild, 1)
      const { x, y } = range.getBoundingClientRect()
      return { paragraph: p.closest('article').dataset.row, x, y }
    })
  try {
    page.setDefaultTimeout(7500)
    await page.route('**/*', mockRoute)
    await page.goto(url)
    await button('Side by side').click()
    await button('Start Translation').click()
    await page.waitForFunction(() => !!window.sendCaption)
    await send([0, true, 'All right.'], [0, false, '好。'], [1, true, 'Friday'])
    const friday = await locate(1, 'original')
    assert.equal(friday.paragraph, '1')
    await send([1, false, '周五吗？'])
    assert.deepEqual(await locate(1, 'original'), friday)

    // A known continuation stays inline even if an initially short draft later
    // becomes a question. Neither language may move into a different block.
    await send([2, true, 'So,'], [2, false, '那么，'], [3, true, 'ready', false])
    const ready = await locate(3, 'original')
    assert.equal(ready.paragraph, '2')
    await send([3, false, '准备好了', false])
    const translated = await locate(3, 'translation')
    await send([3, true, 'ready?'], [3, false, '准备好了吗？'])
    assert.deepEqual(await locate(3, 'original'), ready)
    assert.deepEqual(await locate(3, 'translation'), translated)
    await button('Stacked').click()
    const original = page.getByLabel('Original', { exact: true })
    await original.uncheck()
    assert.equal((await locate(3, 'translation')).paragraph, '2')
    await send([4, true, 'Well,'], [4, false, '好吧，'], [5, false, '周五'])
    const single = await locate(5, 'translation')
    assert.equal(single.paragraph, '4')
    await send([5, true, 'Friday?'])
    assert.deepEqual(await locate(5, 'translation'), single)
    await original.check()
    await send([6, true, 'Actually,'], [6, false, '其实，'], [7, true, 'a'.repeat(48), false])
    const draft = await locate(7, 'original')
    assert.equal(draft.paragraph, '6')
    await send([7, true, 'a'.repeat(49), false])
    assert.equal((await locate(7, 'original')).paragraph, '6')
    await send([7, true, 'a'.repeat(49)], [7, false, '完成。'])
    await send([7, false, '另一个版本。'])
    await page.locator('article[data-row="6"] .warning').waitFor()
    await observe(page, dir, 'F17-stable', { friday, ready, translated, single, draft })
    await button('Stop Translation').click()
    await button('Start Translation').waitFor()
    assert.equal(await page.locator('.reader article time').count(), 8)
    assert.equal((await locate(3, 'translation')).paragraph, '3')
    assert.equal(await page.locator('article[data-row="7"] .warning').count(), 1)
  } finally {
    await page.close()
  }
}

export async function checkGroupingChoices(browser, url, mockRoute, dir) {
  const page = await browser.newPage({
    permissions: ['microphone'],
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const control = page.locator('.grouping select')
  const lines = page.locator('.reader article')
  const pairs = [
    [
      'The crew finished loading the equipment before the afternoon train.',
      '队员们赶在午班列车前装完了设备。',
    ],
    [' By noon,', ' 到中午，'],
    [' we had packed', ' 我们已经打包好'],
    ['  the last box.', '  最后一箱。'],
  ]
  const send = async (...events) => {
    await page.evaluate((events) => {
      for (const event of events) window.sendCaption(...event)
    }, events)
    await page.evaluate(async () => {
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
    })
  }
  const verify = async (mode, groups) => {
    await control.selectOption(mode)
    const result = await lines.evaluateAll((items) =>
      items.map((el) => [...el.querySelectorAll('p[data-side=original]')].map((p) => Number(p.dataset.row))),
    )
    assert.deepEqual(result, groups)
    assert.equal(await lines.locator('time').count(), 0)
    for (const [i, side] of ['original', 'translation'].entries()) {
      assert.deepEqual(
        await lines.locator('p[data-side=' + side + ']').allTextContents(),
        pairs.map((p) => p[i]),
      )
    }
    await observe(page, dir, 'F17-grouping-' + mode, { mode, result })
  }
  const calls = []
  page.on('request', (req) => {
    if (req.url().endsWith('/api/start')) calls.push('start')
  })
  try {
    page.setDefaultTimeout(8000)
    await page.route('**/*', mockRoute)
    await page.goto(url)
    assert.equal(await control.inputValue(), 'paragraphs')
    await button('Side by side').click()
    await button('Start Translation').click()
    await page.waitForFunction(() => !!window.sendCaption)
    await send([0, true, pairs[0][0]], [0, false, pairs[0][1]], [1, true, ' By', false])
    assert.equal(await lines.count(), 1)
    assert.equal(await lines.locator('p[data-final=false]').textContent(), ' By')
    for (let i = 1; i < pairs.length; i++) await send([i, true, pairs[i][0]], [i, false, pairs[i][1]])
    await verify('paragraphs', [[0, 1, 2, 3]])
    assert.equal(await lines.locator('.minor').textContent(), pairs.map((pair) => pair[0]).join(''))
    assert.equal(await lines.locator('.translation').textContent(), pairs.map((pair) => pair[1]).join(''))
    await verify('short', [[0], [1, 2], [3]])
    await verify('sentences', [[0], [1], [2], [3]])
    await button('Stacked').click()
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await control.isVisible())
    await verify('paragraphs', [[0, 1, 2, 3]])
    await changeLanguage(page, 'zh-CN')
    assert.deepEqual(await control.locator('option').allTextContents(), ['自然段', '短句聚合', '逐句'])
    await verify('sentences', [[0], [1], [2], [3]])
    await send([4, true, ' First', false])
    assert.equal(await lines.count(), 5)
    await send([4, true, ' First draft.', true], [4, false, ' 初稿。'], [4, true, ' First draft.', true])
    assert.equal(await lines.count(), 5)
    assert.equal(await lines.last().locator('p[data-final=true]').count(), 2)
    assert.deepEqual(calls, ['start'])
    await button('结束同传').click()
    await button('开始同传').waitFor()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.reload()
    assert.equal(await control.inputValue(), 'sentences')
    await page.locator('.record').click()
    await page.locator('.history-top').waitFor()
    assert.equal(await lines.locator('time').count(), 5)
    const saved = await lines.evaluateAll((rows) =>
      rows.map((el) => [...el.querySelectorAll('p')].map((p) => p.textContent)),
    )
    assert.deepEqual(saved, [...pairs, [' First draft.', ' 初稿。']])
  } finally {
    await page.close()
  }
}
