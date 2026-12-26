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
  let stopRequested
  const requested = new Promise((resolve) => {
    stopRequested = resolve
  })
  const held = new Promise((resolve) => {
    releaseStop = resolve
  })
  const dialogs = []
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message())
    await dialog.dismiss()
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
        if (scenario === 'slow') await new Promise((resolve) => setTimeout(resolve, 9800))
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
            startHttp: 0,
            startError: 'UPSTREAM_TIMEOUT',
            lastHttp: 200,
            reason: 'NO_MATCH',
          })
        else Object.assign(run, { phase: 'running', startHttp: 200, agentId: 'running-fixture' })
      }
      if (op === 'stop') {
        stops.push(id)
        if (scenario === 'unknown') {
          run.phase = 'stopping'
          stopRequested()
          await held
        } else if (scenario === 'stop-offline') {
          scenario = 'run'
          return route.abort()
        }
        Object.assign(run, { phase: 'stopped', leaveHttp: 204, proof: 'Status query: STOPPED' })
        delete run.reason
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
    await requested
    await button('Start Translation').waitFor()
    const elapsed = await page.evaluate(() => window.recoveredAfter)
    assert.ok(elapsed > 0 && elapsed < 5000, 'Cleanup must not block retry controls')
    await alerts.filter({ hasText: 'Start timed out. Try again.' }).waitFor()
    assert.equal(await button('Check stop').count(), 0)
    assert.equal(starts.length, 3)
    assert.deepEqual(stops, [starts[2]])
    assert.ok(await page.evaluate(() => window.testTracks.every((track) => track.readyState === 'ended')))
    await button('Diagnostics').click()
    assert.equal(await metric('Start HTTP'), '—')
    assert.equal(await metric('Start error'), 'UPSTREAM_TIMEOUT')
    assert.equal(await metric('Latest HTTP'), '200')
    assert.equal(await metric('Stop evidence'), 'Unconfirmed')
    await button('Close').click()
    await button('Dismiss').click()
    await openSettings(page)
    await button('Agora V2VT').click()
    await button('Close').click()
    scenario = 'run'
    await button('Start Translation').click()
    await page.locator('.status').filter({ hasText: 'Listening' }).waitFor()
    releaseStop()
    await waitForStop(page, starts[2])
    assert.equal(await page.locator('.status').innerText(), 'Listening')
    assert.equal(runs.get(starts[3]).engine, 'v2vt')
    assert.equal(new Set(starts).size, 4)
    assert.equal(dialogs.length, 0)

    // A failed normal stop retries automatically, without a Check stop control.
    scenario = 'stop-offline'
    await button('Stop Translation').click()
    await button('Start Translation').waitFor()
    await waitForStop(page, starts[3])
    assert.equal(stops.filter((id) => id === starts[3]).length, 2)
    assert.equal(await button('Check stop').count(), 0)

    // A legacy pending record is cleaned automatically after reload.
    runs.get(starts[2]).phase = 'stopping'
    delete runs.get(starts[2]).startHttp
    delete runs.get(starts[2]).startError
    await page.evaluate(async (id) => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('tingyi-checks')
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      const tx = db.transaction('runs', 'readwrite')
      const store = tx.objectStore('runs')
      const req = store.get(id)
      req.onsuccess = () => {
        const old = req.result
        delete old.startUnconfirmed
        old.stop = 'pending'
        store.put(old)
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
      })
      db.close()
      sessionStorage.setItem('tyLast', id)
    }, starts[2])
    await page.reload()
    await waitForStop(page, starts[2])
    await button('Start Translation').waitFor()
    assert.equal(await page.evaluate(() => window.testTracks.length), 0)
    assert.equal(await button('Check stop').count(), 0)
    assert.equal(stops.filter((id) => id === starts[2]).length, 2)
    assert.equal(dialogs.length, 0)
    assert.ok(!(await page.locator('.workspace').innerText()).includes('unconfirmed'))

    // A successful Join close to ten seconds must not hit the old 9.75-second limit.
    scenario = 'slow'
    const before = Date.now()
    await button('Start Translation').click()
    await page.locator('.status').filter({ hasText: 'Listening' }).waitFor({ timeout: 14000 })
    assert.ok(Date.now() - before >= 9800)
    assert.equal(starts.length, 5)
    assert.equal(dialogs.length, 0)
    await button('Stop Translation').click()
    await button('Start Translation').waitFor()
    assert.equal(stops.filter((id) => id === starts[4]).length, 1)
    assert.deepEqual(errors, [])
  } finally {
    releaseStop()
    await page.close()
  }
}

async function waitForStop(page, id) {
  await page.waitForFunction(async (id) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('tingyi-checks')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const run = await new Promise((resolve, reject) => {
      const req = db.transaction('runs').objectStore('runs').get(id)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    db.close()
    return run?.stop === 'stopped'
  }, id)
}
