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
                  keywords: ['fixture-keyword'],
                  rtcConfig: { channelName: 'fixture-channel', pubBotUid: '1234', pubBotToken: '[REDACTED]' },
                }
              : {
                  name: 'fixture-run',
                  properties: {
                    token: '[REDACTED]',
                    channel: 'fixture-channel',
                    asr: { language: source, keywords: ['fixture-keyword'] },
                    translation: { language: target, context: 'fixture-context' },
                    llm: {},
                    parameters: { cascading_graph: 'fixture-graph', data_channel: 'rtc' },
                    tts: { enable: false },
                  },
                },
            null,
            2,
          )
          Object.assign(run, {
            phase: 'rejected',
            startRequest: snapshot,
            startUrl: joinUrl,
            startHttp: 400,
            startError: 'INVALID_ARGUMENT',
          })
        }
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
      assert.ok(await copy().isDisabled())
      await button('Close').click()
      await button('Start Translation').click()
      await button('Start Translation').waitFor()
      await button('Diagnostics').click()
      await section.locator('pre').waitFor()
      assert.equal(await section.locator('pre').innerText(), snapshot)
      assert.equal(await section.locator('.request-url').innerText(), joinUrl)
      await copyUrl().click()
      assert.equal(await page.evaluate(() => window.copied), joinUrl)
      await copy().click()
      assert.equal(await page.evaluate(() => window.copied), snapshot)
      assert.equal(await copy().getAttribute('title'), 'Copied')
      await button('Copy report').click()
      const exported = await page.evaluate(() => window.copied)
      assert.ok(!/startRequest|startUrl|fixture-|\[REDACTED\]/.test(exported))
      await button('Close').click()
      await page.reload()
      await button('Diagnostics').click()
      assert.equal(await section.locator('pre').innerText(), snapshot)
      assert.equal(await section.locator('.request-url').innerText(), joinUrl)
      await button('Close').click()
      await changeLanguage(page, 'zh-CN')
      await page.setViewportSize({ width: 320, height: 640 })
      await button('打开菜单').click()
      await page.getByRole('navigation').getByRole('button', { name: '诊断', exact: true }).click()
      await section.getByRole('heading', { name: '启动请求参数' }).waitFor()
      assert.equal(await section.locator('pre').innerText(), snapshot)
      assert.equal(await section.locator('.request-url').innerText(), joinUrl)
      assert.ok(await section.evaluate((el) => el.scrollWidth <= el.clientWidth))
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
      assert.equal(await section.locator('.request-url').count(), 0)
      assert.ok(await copy().isDisabled())
      assert.deepEqual(errors, [])
    } finally {
      await page.close()
    }
  }
}
