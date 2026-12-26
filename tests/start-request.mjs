import assert from 'node:assert/strict'
import { openSettings, changeLanguage } from './interface-language.mjs'

export async function checkStartRequest(browser, origin, mockRoute) {
  for (const engine of ['v2vt', 'stt']) {
    const page = await browser.newPage({ permissions: ['microphone'], serviceWorkers: 'block' })
    page.setDefaultTimeout(7000)
    const errors = []
    const runs = new Map()
    let snapshot
    page.on('pageerror', () => errors.push('page error'))
    const button = (name) => page.getByRole('button', { name, exact: true }).first()
    const section = page.locator('.start-request')
    const response = page.locator('.join-response')
    const requestId = 'fixture-join-' + engine + '-'.repeat(45)
    const status = engine === 'stt' ? 500 : 400
    const responseBody = JSON.stringify(
      {
        code: 'fixture-error',
        message: 'Provider detail <b>unchanged</b>',
        token: '[REDACTED]',
      },
      null,
      2,
    )
    const bodyCode = section.locator('.request-body pre')
    const copy = () => section.getByRole('button', { name: 'Copy request body', exact: true })
    const copyUrl = () => section.getByRole('button', { name: 'Copy Join URL', exact: true })
    const joinUrl =
      'https://api.agora.io/api/' +
      (engine === 'stt' ? 'speech-to-text' : 'sample') +
      '/v1/projects/fixture-app/join'
    try {
      await page.routeWebSocket('**/*', (socket) => socket.close())
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (text) => {
              window.copied = text
            },
          },
        })
      })
      await page.route('**/*', async (route) => {
        const req = route.request()
        const u = new URL(req.url())
        if (u.origin !== origin) {
          errors.push('outside')
          return route.abort()
        }
        if (!u.pathname.startsWith('/api/')) return mockRoute(route)
        const { id, source, target } = req.postDataJSON()
        const op = u.pathname.slice(5)
        if (op === 'config')
          return route.fulfill({
            json: {
              local: true,
              configured: true,
              enabled: true,
              provider: true,
            },
          })
        if (op === 'prepare') {
          runs.set(id, { id, engine, source, target, epoch: 1, phase: 'prepared' })
          return route.fulfill({
            json: {
              appId: 'fixture',
              uid: 12,
              agent: 1234,
              channel: 'fixture',
              rtc: 'fixture',
              rtm: 'fixture',
              engine,
              epoch: 1,
            },
          })
        }
        const run = runs.get(id)
        if (!run) return route.fulfill({ json: {}, status: 404 })
        if (op === 'start') {
          snapshot = JSON.stringify(
            engine === 'stt'
              ? {
                  name: 'fixture-run',
                  languages: [source],
                  keywords: Array.from({ length: 24 }, (_, i) => 'fixture-keyword-' + i),
                  rtcConfig: { channelName: 'fixture-channel', pubBotUid: '1234', pubBotToken: '[REDACTED]' },
                }
              : {
                  name: 'fixture-run',
                  properties: {
                    token: '[REDACTED]',
                    channel: 'fixture-channel',
                    asr: { language: source, keywords: ['fixture-keyword'] },
                    translation: { language: target, context: 'fixture-context' },
                    parameters: { data_channel: 'rtc' },
                    tts: { enable: false },
                  },
                },
            null,
            2,
          )
          Object.assign(run, {
            phase: status === 500 ? 'uncertain' : 'rejected',
            startRequest: snapshot,
            startUrl: joinUrl,
            startHttp: status,
            startError: status === 500 ? 'HTTP_500' : 'INVALID_ARGUMENT',
            joinResponse: { http: status, elapsedMs: 328, requestId, body: responseBody },
          })
        }
        if (op === 'stop')
          Object.assign(run, { phase: 'stopped', lastHttp: 200, proof: 'Status query: STOPPED' })
        return route.fulfill({ json: run })
      })
      await page.goto(origin)
      if (engine === 'stt') {
        await openSettings(page)
        await button('Agora STT').click()
        await button('Close').click()
      }
      await button('Diagnostics').click()
      await section.getByText(/No captured start request/).waitFor()
      await response.getByText(/No Join response captured/).waitFor()
      assert.ok(await copy().isDisabled())
      assert.ok(await copyUrl().isDisabled())
      await button('Close').click()
      await button('Start Translation').click()
      await button('Start Translation').waitFor()
      await button('Diagnostics').click()
      await bodyCode.waitFor()
      assert.equal(await bodyCode.innerText(), snapshot)
      assert.equal(await section.locator('.request-url').innerText(), joinUrl)
      await checkCopyPlacement(section)
      await response.getByRole('heading', { name: 'Join API Response' }).waitFor()
      assert.equal(await response.locator('pre').innerText(), responseBody)
      assert.equal(await response.locator('pre b').count(), 0)
      await response.getByText(String(status), { exact: true }).waitFor()
      await response.getByText('328 ms', { exact: true }).waitFor()
      await checkCopyPlacement(response, 1)
      await response.getByRole('button', { name: 'Copy response body' }).click()
      assert.equal(await page.evaluate(() => window.copied), responseBody)
      await response.getByRole('button', { name: 'Copy request ID' }).click()
      assert.equal(await page.evaluate(() => window.copied), requestId)
      await copyUrl().click()
      assert.equal(await page.evaluate(() => window.copied), joinUrl)
      await copy().click()
      assert.equal(await page.evaluate(() => window.copied), snapshot)
      assert.equal(await copy().getAttribute('title'), 'Copied')
      await button('Copy report').click()
      const exported = await page.evaluate(() => window.copied)
      assert.ok(!/joinResponse|startRequest|startUrl|fixture-|Provider detail|\[REDACTED\]/.test(exported))
      await button('Close').click()
      await page.reload()
      await button('Diagnostics').click()
      assert.equal(await bodyCode.innerText(), snapshot)
      assert.equal(await response.locator('pre').innerText(), responseBody)
      assert.equal(await section.locator('.request-url').innerText(), joinUrl)
      await button('Close').click()
      await changeLanguage(page, 'zh-CN')
      await page.setViewportSize({ width: 320, height: 640 })
      await button('打开菜单').click()
      await page.getByRole('navigation').getByRole('button', { name: '诊断', exact: true }).click()
      await section.getByRole('heading', { name: '启动请求参数' }).waitFor()
      await response.getByRole('heading', { name: 'Join 接口响应' }).waitFor()
      assert.ok(await response.evaluate((el) => el.scrollWidth <= el.clientWidth))
      await checkCopyPlacement(response, 1)
      await response.getByRole('button', { name: '复制响应正文' }).click()
      assert.equal(await page.evaluate(() => window.copied), responseBody)
      assert.equal(await bodyCode.innerText(), snapshot)
      assert.equal(await section.locator('.request-url').innerText(), joinUrl)
      assert.ok(await section.evaluate((el) => el.scrollWidth <= el.clientWidth))
      await checkCopyPlacement(section)
      await section.getByRole('button', { name: '复制请求参数', exact: true }).click()
      assert.equal(await page.evaluate(() => window.copied), snapshot)
      await section.getByRole('button', { name: '复制 Join 地址', exact: true }).click()
      assert.equal(await page.evaluate(() => window.copied), joinUrl)
      await button('关闭').click()
      await page.setViewportSize({ width: 1320, height: 834 })
      await changeLanguage(page, 'en-US')
      await openSettings(page)
      await button(engine === 'stt' ? 'Agora V2VT' : 'Agora STT').click()
      await button('Close').click()
      await button('Diagnostics').click()
      await section.getByText(/No captured start request/).waitFor()
      assert.equal(await response.locator('pre').count(), 0)
      assert.ok(!(await response.innerText()).includes(requestId))
      assert.equal(await section.locator('.request-url').innerText(), '—')
      assert.ok(await copy().isDisabled())
      assert.ok(await copyUrl().isDisabled())
      assert.deepEqual(errors, [])
    } finally {
      await page.close()
    }
  }
}

async function checkCopyPlacement(section, count = 2) {
  const blocks = section.locator('.request-code')
  assert.equal(await blocks.count(), count)
  for (const block of await blocks.all()) {
    const copy = block.getByRole('button')
    await copy.scrollIntoViewIfNeeded()
    const before = await copy.boundingBox()
    assert.ok(
      await block.evaluate((el) => {
        const box = el.getBoundingClientRect()
        const button = el.querySelector('button').getBoundingClientRect()
        const content = el.querySelector('pre').getBoundingClientRect()
        return (
          button.width >= 44 &&
          button.height >= 44 &&
          button.top >= box.top &&
          button.top - box.top < 12 &&
          box.right >= button.right &&
          box.right - button.right < 12 &&
          button.bottom <= content.top &&
          el.scrollWidth <= el.clientWidth
        )
      }),
      'Copy must be inside the top-right corner of its own code block',
    )
    await block.locator('pre').evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    assert.deepEqual(await copy.boundingBox(), before, 'Scrolling code must leave the copy button fixed')
  }
}
