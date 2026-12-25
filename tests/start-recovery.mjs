import assert from 'node:assert/strict'
import { changeLanguage, openSettings } from './interface-language.mjs'
import { chooseLanguage } from './selection.mjs'

// All media and both provider SDKs are fixtures. Fail closed on non-local requests.
export async function checkStartRecovery(browser, origin, mockRoute) {
  const page = await browser.newPage({ permissions: ['microphone'], serviceWorkers: 'block' })
  const errors = []
  const starts = []
  const stops = []
  const runs = new Map()
  const alerts = page.locator('aside[role=alert]')
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const metric = (label) =>
    page.locator('.diag').getByText(label, { exact: true }).locator('+ dd').innerText()
  let scenario = 'reject'
  let releaseStop
  const held = new Promise((resolve) => {
    releaseStop = resolve
  })
  const dialogs = []
  let accept = false
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message())
    if (accept) await dialog.accept()
    else await dialog.dismiss()
  })
  try {
    page.setDefaultTimeout(7500)
    page.on('pageerror', (e) => errors.push(e.name))
    await page.routeWebSocket('**/*', (s) => s.close())
    await page.addInitScript(() => {
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      const send = window.fetch.bind(window)
      window.fetch = (path, options) => {
        if (path === '/api/start') {
          const submitted = performance.now()
          const observer = new MutationObserver(() => {
            if (!document.querySelector('footer .actions .primary:enabled')) return
            window.recoveredAfter = performance.now() - submitted
            observer.disconnect()
          })
          window.recoveredAfter = undefined
          observer.observe(document.body, { childList: true, subtree: true, attributes: true })
        }
        return send(path, options)
      }
      window.testTracks = []
      navigator.mediaDevices.getUserMedia = async (options) => {
        const stream = await open(options)
        window.testTracks.push(...stream.getTracks())
        return stream
      }
    })
    await page.route('**/*', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin !== origin) {
        errors.push('outside')
        return route.abort()
      }
      if (!url.pathname.startsWith('/api/') || url.pathname === '/api/config') return mockRoute(route)
      const { id, engine, source, target } = req.postDataJSON()
      const op = url.pathname.slice(5)
      if (op === 'prepare') {
        runs.set(id, { id, engine, source, target, phase: 'prepared', epoch: 1 })
        return route.fulfill({
          json: {
            engine,
            rtc: 'fixture',
            rtm: 'fixture',
            uid: 12,
            agent: 1234,
            channel: 'fixture',
            appId: 'fixture',
            epoch: 1,
          },
        })
      }
      const run = runs.get(id)
      if (!run) return route.fulfill({ status: 404, json: {} })
      if (op === 'start') {
        starts.push(id)
        if (scenario === 'reject')
          Object.assign(run, {
            phase: 'rejected',
            startHttp: 400,
            startError: 'INVALID_ARGUMENT',
            lastHttp: 400,
            proof: 'Explicit rejection',
          })
        else if (scenario === 'unknown')
          Object.assign(run, {
            phase: 'uncertain',
            startHttp: 503,
            startError: 'HTTP_503',
            lastHttp: 200,
            reason: 'NO_MATCH',
          })
        else Object.assign(run, { phase: 'running', startHttp: 200, agentId: 'running-fixture' })
      }
      if (op === 'stop') {
        stops.push(id)
        if (scenario === 'unknown') {
          run.phase = 'stopping'
          await held
        } else if (scenario === 'stop-offline') return route.abort()
        else Object.assign(run, { phase: 'stopped', leaveHttp: 204, proof: 'Status query: STOPPED' })
      }
      return route.fulfill({ json: run })
    })
    await page.goto(origin)
    await openSettings(page)
    await button('Agora STT').click()
    await button('Close').click()
    await chooseLanguage(page, 'Source language', 'auto')
    await button('Start Translation').click()
    await alerts.filter({ hasText: 'STT · Start failed · HTTP 400' }).waitFor()
    await button('Start Translation').waitFor()
    assert.equal(runs.get(starts[0]).source, 'auto')
    assert.equal(runs.get(starts[0]).engine, 'stt')
    assert.deepEqual(stops, [])
    assert.equal(await page.evaluate(() => window.testTracks[0].readyState), 'ended')
    await button('Diagnostics').click()
    assert.equal(await metric('Start HTTP'), '400')
    assert.equal(await metric('Start error'), 'INVALID_ARGUMENT')
    assert.equal(await metric('Start reason'), 'Invalid request parameters.')
    assert.equal(await metric('Stop HTTP'), '—')
    await button('Close').click()
    await changeLanguage(page, 'zh-CN')
    await page.setViewportSize({ width: 320, height: 640 })
    await alerts.filter({ hasText: '启动失败' }).waitFor()
    assert.ok(await alerts.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await button('关闭提示').click()
    assert.equal(await alerts.count(), 0)
    await page.setViewportSize({ width: 1320, height: 810 })
    await changeLanguage(page, 'en-US')
    await chooseLanguage(page, 'Source language', 'en-US')
    await button('Start Translation').click()
    await button('Try again').waitFor()
    assert.equal(runs.get(starts[1]).source, 'en-US')
    scenario = 'unknown'
    await button('Try again').click()
    await button('Stopping…').waitFor()
    assert.equal(
      await page.locator('footer .device select:disabled').evaluate((el) => getComputedStyle(el).opacity),
      '0',
    )
    await button('Start Translation').waitFor({ timeout: 11000 })
    const elapsed = await page.evaluate(() => window.recoveredAfter)
    assert.ok(elapsed > 0 && elapsed <= 10000, 'Start controls were unavailable for ' + elapsed + ' ms')
    assert.equal(starts.length, 3)
    assert.deepEqual(stops, [starts[2]])
    assert.ok(await page.evaluate(() => window.testTracks.every((track) => track.readyState === 'ended')))
    await button('Diagnostics').click()
    assert.equal(await metric('Start HTTP'), '503')
    assert.equal(await metric('Latest HTTP'), '200')
    assert.equal(await metric('Stop evidence'), 'Unconfirmed')
    await button('Close').click()
    await button('Try again').click()
    assert.equal(dialogs.length, 1)
    assert.match(dialogs[0], /duplicate charges/)
    assert.equal(starts.length, 3)
    await button('Dismiss').click()
    await button('Start Translation').click()
    assert.equal(dialogs.length, 2)
    assert.equal(await page.evaluate(() => window.testTracks.length), 3)
    releaseStop()

    // Simulate an older pending record that predates both the flag and join snapshot.
    delete runs.get(starts[2]).startHttp
    delete runs.get(starts[2]).startError
    await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('tingyi-checks')
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      const tx = db.transaction('runs', 'readwrite')
      const store = tx.objectStore('runs')
      const req = store.get(sessionStorage.getItem('tyLast'))
      req.onsuccess = () => {
        const old = req.result
        delete old.startUnconfirmed
        store.put(old)
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
      })
      db.close()
    })
    await page.reload()
    await alerts.filter({ hasText: 'Start unconfirmed' }).waitFor()
    assert.equal(await page.evaluate(() => window.testTracks.length), 0)
    await button('Diagnostics').click()
    assert.equal(await metric('Start HTTP'), '—')
    assert.equal(await metric('Reason'), 'NO_MATCH')
    await button('Close').click()
    await openSettings(page)
    await button('Agora V2VT').click()
    await button('Close').click()
    scenario = 'run'
    accept = true
    await button('Start Translation').click()
    await page.locator('.status').filter({ hasText: 'Listening' }).waitFor()
    assert.equal(dialogs.length, 3)
    assert.equal(runs.get(starts[3]).engine, 'v2vt')
    assert.equal(new Set(starts).size, 4)
    assert.equal(starts.length, 4)
    scenario = 'stop-offline'
    await button('Stop Translation').click()
    await alerts.filter({ hasText: 'Stop unconfirmed' }).waitFor()
    assert.equal(await button('Try again').count(), 0)
    scenario = 'stop'
    await button('Check stop').click()
    await alerts.filter({ hasText: 'Stop confirmed' }).waitFor()
    assert.deepEqual(stops, [starts[2], starts[3], starts[3]])
    assert.deepEqual(errors, [])
  } finally {
    releaseStop()
    await page.close()
  }
}
