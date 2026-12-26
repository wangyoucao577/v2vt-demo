import { chooseLanguage } from './selection.mjs'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'

// Drive the production UI with an RTC fixture. Never load a real vendor SDK or call a provider.
export async function checkSttIntegration(browser, origin, mockRoute) {
  const page = await browser.newPage({ permissions: ['microphone'], serviceWorkers: 'block' })
  const errors = []
  const calls = []
  let run
  let rtmLoads = 0
  const pageButton = (name) => page.getByRole('button', { name, exact: true }).first()
  const panel = page.getByRole('dialog')
  const openSettings = () => pageButton('Settings').click()
  const close = () => panel.getByRole('button', { name: 'Close', exact: true }).click()
  const packet = (frame, sender = 22) =>
    page.evaluate(
      ([sender, bytes]) => window.sendData(sender, new Uint8Array(bytes)),
      [sender, [...gzipSync(JSON.stringify(frame))]],
    )
  const sample = (id) => ({
    uid: 11,
    sentenceId: id,
    textTs: id,
    offset: id * 1000,
    duration: 500,
    isFinal: true,
  })
  const original = (id, text) => ({
    transcript: { ...sample(id), language: 'en-US', results: [{ text, isFinal: true }] },
  })
  const translated = (id, text) => ({
    translation: { ...sample(id), results: [{ language: 'zh-CN', texts: [text], isFinal: true }] },
  })
  try {
    page.setDefaultTimeout(9000)
    page.on('pageerror', () => errors.push('page'))
    await page.routeWebSocket('**/*', (socket) => socket.close())
    await page.route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) {
        errors.push('network')
        return route.abort()
      }
      if (url.pathname.includes('agora-rtm-')) rtmLoads++
      if (!url.pathname.startsWith('/api/')) return mockRoute(route)
      const op = url.pathname.slice(5)
      const { id, engine, source, target } = request.postDataJSON()
      const ok = (json) => route.fulfill({ json })
      calls.push(op)
      if (op === 'config')
        return ok({
          configured: true,
          provider: true,
          enabled: true,
          pairs: [
            ['en-US', 'zh-CN'],
            ['en-US', 'ja-JP'],
          ],
          sttPairs: [['en-US', 'zh-CN']],
        })
      if (op === 'probe')
        return ok({ http: 200, reason: engine === 'stt' ? 'LIST_AVAILABLE' : 'WRONG_ENGINE' })
      if (op === 'prepare') {
        if (engine !== 'stt' || source !== 'en-US' || target !== 'zh-CN' || run)
          errors.push('wrong scope')
        run = { id, phase: 'prepared', engine, epoch: 1 }
      }
      if (!run || run.id !== id) return route.fulfill({ status: 404, json: {} })
      if (op === 'resume') {
        if (engine !== 'stt') errors.push('wrong resume')
        run.epoch++
      }
      if (['prepare', 'resume', 'renew'].includes(op))
        return ok({
          engine: 'stt',
          rtc: 'fixture',
          channel: 'sample',
          uid: 11,
          agent: 22,
          epoch: run.epoch,
          appId: 'fixture',
        })
      if (op === 'start') run.phase = 'running'
      if (op === 'stop') run.phase = 'stopped'
      return ok(run)
    })
    await page.goto(origin)
    await chooseLanguage(page, 'Target language', 'ja-JP')
    await openSettings()
    assert.equal(await pageButton('Agora V2VT').getAttribute('aria-pressed'), 'true')
    await pageButton('Agora STT').click()
    await pageButton('Check connection').click()
    await panel.getByText('Connection verified').waitFor()
    await close()
    await page.reload()
    await page.getByLabel('Target language').waitFor()
    assert.equal(await page.getByLabel('Target language').getAttribute('value'), 'ja-JP')
    await chooseLanguage(page, 'Target language', 'zh-CN')
    await page.setViewportSize({ width: 320, height: 640 })
    await openSettings()
    assert.equal(await pageButton('Agora STT').getAttribute('aria-pressed'), 'true')
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await pageButton('Check SDKs').click()
    await panel.getByText('RTC loaded', { exact: true }).waitFor()
    await close()
    await page.setViewportSize({ width: 1280, height: 830 })
    await pageButton('Start Translation').click()
    await page.locator('.status').filter({ hasText: 'Listening' }).waitFor()
    await openSettings()
    assert.ok(await pageButton('Agora V2VT').isDisabled())
    await close()
    assert.ok(await pageButton('Swap languages').isDisabled())
    await pageButton('Side by side').click()
    await packet(original(1, 'Ignored'), 33)
    await packet(translated(1, '第一行'))
    const firstTranslation = page.getByText('第一行', { exact: true })
    const initial = await firstTranslation.boundingBox()
    await packet(original(1, 'First line'))
    await packet(original(1, 'First line'))
    await page.getByText('First line', { exact: true }).waitFor()
    const left = await page.getByText('First line', { exact: true }).boundingBox()
    assert.ok(left.x + left.width < initial.x)
    assert.deepEqual(await firstTranslation.boundingBox(), initial)
    assert.equal(await page.locator('.reader article').count(), 1)
    const grouping = page.getByLabel('Live caption grouping')
    assert.equal(await grouping.inputValue(), 'paragraphs')
    await packet(original(2, '  continues.'))
    await packet(translated(2, '  继续。'))
    await page.getByText('continues.', { exact: true }).waitFor()
    await page.getByText('继续。', { exact: true }).waitFor()
    assert.equal(await page.locator('.reader article').count(), 1)
    assert.equal(await page.locator('.reader .minor').textContent(), 'First line  continues.')
    await grouping.selectOption('sentences')
    assert.equal(await page.locator('.reader article').count(), 2)
    await grouping.selectOption('paragraphs')
    assert.equal(await page.locator('.reader article').count(), 1)
    await page.evaluate(() => window.expireRtc())
    await page.waitForFunction(() => window.renewedRtc === true)
    await page.evaluate(() => window.setRtcState('RECONNECTING'))
    await page.locator('aside').filter({ hasText: 'RTC audio disconnected' }).waitFor()
    await page.evaluate(() => window.setRtcState('CONNECTED'))
    await page
      .locator('aside')
      .filter({ hasText: 'RTC audio disconnected' })
      .waitFor({ state: 'hidden' })
    await pageButton('Diagnostics').click()
    await panel.getByText('RTC DataStream', { exact: true }).waitFor()
    assert.ok(!(await panel.innerText()).includes('RTM'))
    await close()
    // Another tab has changed the default. The stored task must still resume in STT.
    await page.evaluate(() => localStorage.setItem('tingyi.engine', 'v2vt'))
    await page.reload()
    await page.locator('.status').filter({ hasText: 'Listening' }).waitFor()
    await page.getByText('第一行', { exact: true }).waitFor()
    assert.equal(calls.filter((op) => op === 'resume').length, 1)
    assert.equal(calls.filter((op) => op === 'start').length, 1)
    // Editing the local title must not interrupt capture or be lost in the final session save.
    await page.locator('.record-more').first().click()
    assert.ok(await page.getByRole('menuitem', { name: 'Delete' }).isDisabled())
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    await page.getByRole('textbox', { name: 'Record name' }).fill('Caption review')
    await pageButton('Save').click()
    await page.locator('.record strong').filter({ hasText: 'Caption review' }).waitFor()
    await packet(original(3, 'Last line'))
    await pageButton('Stop Translation').click()
    await packet(translated(3, '最后一行'))
    await pageButton('Start Translation').waitFor()
    assert.equal(calls.filter((op) => op === 'stop').length, 1)
    assert.equal(rtmLoads, 0)
    await page.reload()
    await page.locator('.record').filter({ hasText: 'STT' }).filter({ hasText: 'Caption review' }).first().click()
    await page.locator('.history-top b').filter({ hasText: 'Caption review' }).waitFor()
    await page.getByText('最后一行', { exact: true }).waitFor()
    assert.equal(await page.locator('.reader article').count(), 3)
    assert.deepEqual(await page.locator('.reader article').nth(1).locator('p').allTextContents(), ['  continues.', '  继续。'])
    await pageButton('Back').first().click()
    await openSettings()
    await pageButton('Agora STT').click()
    await pageButton('Agora V2VT').click()
    await close()
    assert.equal(await page.getByLabel('Target language').getAttribute('value'), 'zh-CN')
    await openSettings()
    await pageButton('Check SDKs').click()
    await panel.getByText('RTC and RTM loaded', { exact: true }).waitFor()
    assert.ok(rtmLoads > 0)
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}
