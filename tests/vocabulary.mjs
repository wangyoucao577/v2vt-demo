import assert from 'node:assert/strict'
import { chooseLanguage } from './selection.mjs'
import { openSettings, changeLanguage } from './interface-language.mjs'

export async function checkVocabulary(browser, origin, mockRoute) {
  const page = await browser.newPage({ permissions: ['microphone'], serviceWorkers: 'block' })
  page.setDefaultTimeout(7000)
  let account = 'first-profile'
  let run
  const starts = []
  const errors = []
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const editor = page.locator('.vocabulary')
  const field = (name) => editor.getByRole('textbox', { name, exact: true })
  const words = 'FixtureWord\nSample phrase'
  const save = async () => {
    await button('Save').click()
    await editor.getByRole('button', { name: 'Saved', exact: true }).waitFor()
    assert.equal(await editor.getByRole('status').innerText(), '')
  }
  try {
    page.on('pageerror', () => errors.push('page'))
    await page.routeWebSocket('**/*', (sock) => sock.close())
    await page.route('**/*', async (route) => {
      const req = route.request(),
        u = new URL(req.url())
      if (u.origin !== origin) {
        errors.push('outside')
        return route.abort()
      }
      if (!u.pathname.startsWith('/api/')) return mockRoute(route)
      const op = u.pathname.slice(5)
      const data = req.postDataJSON()
      const ok = (json) => route.fulfill({ json })
      if (op !== 'start' && (data.vocabulary || data.vocabularyScope)) errors.push(op)
      if (op === 'config')
        return ok({
          enabled: true,
          configured: true,
          provider: true,
          github: true,
          vocabularyScope: account,
          pairs: [['en-US', 'zh-CN']],
          sttPairs: [['en-US', 'zh-CN']],
        })
      if (op === 'prepare') {
        run = {
          id: data.id,
          phase: 'prepared',
          engine: data.engine,
          source: data.source,
          target: data.target,
        }
        return ok({
          epoch: 1,
          engine: data.engine,
          appId: 'fixture',
          uid: 12,
          agent: 1234,
          channel: 'fixture',
          rtc: 'sample',
          rtm: 'sample',
        })
      }
      if (op === 'start') {
        starts.push({
          source: run.source,
          target: run.target,
          engine: run.engine,
          scope: data.vocabularyScope,
          vocabulary: data.vocabulary,
        })
        run.phase = run.engine === 'stt' ? 'rejected' : 'running'
        if (run.phase === 'rejected') {
          run.lastHttp = 400
          run.reason = 'HTTP_400'
        }
      }
      if (op === 'stop' && run.phase !== 'rejected') run.phase = 'stopped'
      return ok(run)
    })
    await page.goto(origin)
    await openSettings(page)
    await button('Keywords, terms and context').click()
    await field('Recognition keywords').fill(' FixtureWord \nSample phrase\n\nFixtureWord')
    await field('Translation terms').fill('bad line')
    await button('Save').click()
    await editor.getByRole('alert').waitFor()
    await field('Translation terms').fill(' Agent = 智能体 ')
    await field('Context').fill('demo meeting')
    await save()
    assert.equal(await field('Recognition keywords').inputValue(), words)
    await button('Agora STT').click()
    assert.equal(await editor.locator('textarea').count(), 1)
    await editor.getByRole('switch').click()
    await save()
    await page.reload()
    await openSettings(page)
    await button('Keywords').click()
    assert.equal(await field('Recognition keywords').inputValue(), words)
    assert.equal(await editor.getByRole('switch').getAttribute('aria-checked'), 'false')
    await editor.getByRole('switch').click()
    await save()
    await button('Close').click()
    await chooseLanguage(page, 'Source language', 'auto')
    await chooseLanguage(page, 'Target language', 'fr-FR')
    await button('Start Translation').click()
    await page.getByRole('alert').filter({ hasText: 'STT · Start failed · HTTP 400 · Check language and vocabulary settings.' }).waitFor()
    await button('Start Translation').waitFor()
    assert.deepEqual(starts, [
      {
        source: 'auto',
        target: 'fr-FR',
        engine: 'stt',
        scope: account,
        vocabulary: { keywords: words.split('\n') },
      },
    ])
    await openSettings(page)
    await button('Agora V2VT').click()
    await button('Keywords, terms and context').click()
    assert.equal(await field('Translation terms').inputValue(), 'Agent=智能体')
    assert.equal(await field('Context').inputValue(), 'demo meeting')
    await button('Close').click()
    await button('Start Translation').click()
    await page.locator('.status').filter({ hasText: 'Listening' }).waitFor()
    assert.deepEqual(starts[1], {
      source: 'auto',
      target: 'fr-FR',
      engine: 'v2vt',
      scope: account,
      vocabulary: {
        keywords: words.split('\n'),
        terms: [{ source: 'Agent', target: '智能体' }],
        context: 'demo meeting',
      },
    })
    await openSettings(page)
    await button('Keywords, terms and context').click()
    await field('Context').waitFor()
    assert.ok(await field('Context').isDisabled())
    await button('Close').click()
    await button('Stop Translation').click()
    await button('Start Translation').waitFor()
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (value) => {
            window.report = value
          },
        },
      }),
    )
    await button('Diagnostics').click()
    await button('Copy report').click()
    await page.waitForFunction(() => !!window.report)
    assert.ok(await page.evaluate(() => !/FixtureWord|demo meeting|first-profile/.test(window.report)))
    await button('Close').click()
    account = 'second-profile'
    await openSettings(page)
    await button('Keywords, terms and context').click()
    await editor.getByText('Account changed. Reload to continue.').waitFor()
    assert.equal(await editor.locator('textarea').count(), 0)
    await page.reload()
    await openSettings(page)
    await button('Keywords, terms and context').click()
    assert.equal(await field('Recognition keywords').inputValue(), '')
    await button('Close').click()
    account = 'first-profile'
    await page.reload()
    await changeLanguage(page, 'zh-CN')
    await page.setViewportSize({ width: 320, height: 620 })
    await openSettings(page)
    await button('热词、翻译术语与上下文').click()
    assert.equal(await field('识别热词').inputValue(), words)
    assert.ok(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await editor.getByRole('button', { name: '清空' }).first().click()
    await button('保存').click()
    await editor.getByRole('button', { name: '已保存', exact: true }).waitFor()
    assert.equal(await field('识别热词').inputValue(), '')
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}
