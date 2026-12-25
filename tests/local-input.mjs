import assert from 'node:assert/strict'
import { observe } from './captions.mjs'

async function checkInputName(page, dir, name) {
  const actual = await page.evaluate(() => window.inputs.at(-1).label)
  const expected = actual || 'Route unavailable'
  const button = (label) => page.getByRole('button', { name: label, exact: true })
  const main = await page.locator('footer .device span').innerText()
  await button('Settings').click()
  const settings = await page.getByRole('dialog').locator('.device span').innerText()
  await button('Close').click()
  await button('Diagnostics').click()
  const diagnostics = await page.locator('.diag section:first-of-type > p').innerText()
  await observe(page, dir, 'F06-' + name, { actual, main, settings, diagnostics })
  assert.equal(Boolean(actual), name !== 'unlabeled')
  assert.deepEqual([main, settings, diagnostics], [expected, expected, expected])
  await button('Close').click()
  return actual
}

async function changeInputs(page, dir) {
  const chooser = page.locator('footer .device select')
  const choices = await chooser.evaluate((node) =>
    Array.from(node.options)
      .filter((opt) => opt.value && !['default', 'communications'].includes(opt.value))
      .map((opt) => opt.index),
  )
  assert.ok(choices.length >= 2)
  const labels = []
  for (const [i, index] of choices.slice(0, 2).entries()) {
    await chooser.selectOption({ index })
    if (!i) await page.getByRole('button', { name: 'Test microphone', exact: true }).click()
    await page.waitForFunction((index) => {
      const input = document.querySelector('footer .device select')
      const track = window.inputs.at(-1)
      return (
        input.selectedIndex === index &&
        track.readyState === 'live' &&
        track.getSettings().deviceId === input.value &&
        !input.disabled
      )
    }, index)
    const state = await chooser.evaluate((input) => ({
      index: input.selectedIndex,
      matches: window.inputs.at(-1).getSettings().deviceId === input.value,
      tracks: window.inputs.map((t) => t.readyState),
    }))
    await observe(page, dir, 'F05-input-' + i, state)
    assert.ok(state.matches)
    assert.deepEqual(state.tracks, i ? ['ended', 'ended', 'live'] : ['ended', 'live'])
    labels.push(await checkInputName(page, dir, 'input-' + i))
  }
  assert.notEqual(labels[0], labels[1])
  await page.evaluate(() => (window.omitLabel = true))
  await chooser.selectOption({ index: 0 })
  await page.waitForFunction(
    () => window.inputs.length === 4 && !document.querySelector('footer select').disabled,
  )
  await checkInputName(page, dir, 'unlabeled')
  await page.getByRole('button', { name: 'End test' }).click()
  await page.waitForFunction(() => window.inputs.every((t) => t.readyState === 'ended'))
}

async function checkLevel(page, dir) {
  await page.evaluate(async () => {
    const ctx = new AudioContext()
    const tone = ctx.createOscillator()
    tone.frequency.value = 500
    const gain = ctx.createGain()
    gain.gain.value = 0
    // Feed a track directly, never the speaker output.
    const target = ctx.createMediaStreamDestination()
    tone.connect(gain).connect(target)
    tone.start()
    await ctx.resume()
    window.signal = { ctx, tone, gain, track: target.stream.getAudioTracks()[0] }
    navigator.mediaDevices.getUserMedia = async () => target.stream
  })
  try {
    await page.getByRole('button', { name: 'Test microphone', exact: true }).click()
    await page.getByRole('heading', { name: 'Local microphone test' }).waitFor()
    const readings = []
    for (const gain of [0, 0.02, 0.12, 0]) {
      const frame = await page.evaluate((v) => {
        window.signal.gain.gain.value = v
        return Number(document.querySelector('[data-stat=windows]').textContent)
      }, gain)
      const measurement = await page.waitForFunction(
        ({ gain, frame }) => {
          const stat = (key) => Number(document.querySelector('[data-stat=' + key + ']').textContent)
          const rms = stat('rms')
          if (stat('windows') < frame + 4 || Math.abs(rms - gain / Math.sqrt(2)) > 0.002) return false
          const meter = document.querySelector('footer [role=meter]')
          return {
            rms,
            frames: stat('windows'),
            value: Number(meter.getAttribute('aria-valuenow')),
            bars: [...meter.querySelectorAll('.filled')].filter((el) => el.clientWidth > 0).length,
          }
        },
        { gain, frame },
      )
      readings.push(await measurement.jsonValue())
    }
    await page.getByRole('button', { name: 'End test' }).click()
    await page.waitForFunction(() => window.signal.track.readyState === 'ended')
    await observe(page, dir, 'F07-levels', readings)
    for (const key of ['rms', 'value', 'bars']) {
      const [silent, soft, loud, quiet] = readings.map((sample) => sample[key])
      assert.equal(silent, 0)
      assert.ok(soft > 0 && loud > soft)
      assert.equal(quiet, 0)
    }
  } finally {
    await page.evaluate(async () => {
      const { tone, track, ctx } = window.signal
      tone.stop()
      track.stop()
      await ctx.close()
    })
  }
}

// Use the local unconfigured Worker and Chrome's fake devices. No SDK or remote operations.
export async function checkLocalInput(browser, url, dir) {
  const page = await browser.newPage({ permissions: ['microphone'], serviceWorkers: 'block' })
  const unexpected = []
  const pending = Promise.withResolvers()
  try {
    page.setDefaultTimeout(8000)
    page.on('pageerror', () => unexpected.push('page error'))
    await page.routeWebSocket('**/*', (socket) => {
      unexpected.push('websocket')
      return socket.close()
    })
    await page.route('**/*', (route) => {
      const { origin, pathname } = new URL(route.request().url())
      if (
        origin === url &&
        (pathname === '/' || pathname === '/api/config' || pathname.startsWith('/assets/'))
      )
        return route.continue()
      unexpected.push('unexpected request')
      return route.abort()
    })
    await page.addInitScript(() => {
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      window.inputs = []
      navigator.mediaDevices.getUserMedia = async (opts) => {
        const stream = await open(opts)
        if (window.omitLabel) Object.defineProperty(stream.getAudioTracks()[0], 'label', { value: '' })
        window.inputs.push(...stream.getAudioTracks())
        return stream
      }
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.route(url + '/api/config', async (route) => {
      await pending.promise
      await route.continue()
    })
    await page.goto(url)
    // Hold the configuration response until local capture is already running.
    assert.ok(await button('Start Translation').isDisabled())
    await button('Test microphone').click()
    await page.getByRole('heading', { name: 'Local microphone test' }).waitFor()
    await page.waitForFunction(() => window.inputs.some((t) => t.readyState === 'live'))
    const config = page.waitForResponse(url + '/api/config')
    pending.resolve()
    const result = await config
    assert.equal(result.status(), 200)
    const { local, configured, enabled } = await result.json()
    assert.ok(local && configured === false && enabled === false)
    await button('Diagnostics').click()
    const panel = page.getByRole('dialog', { name: 'Diagnostics' })
    await panel.getByRole('heading', { name: 'Basic Info' }).waitFor()
    assert.equal(await panel.locator('.basic-info button:disabled').count(), 5)
    assert.deepEqual(await panel.locator('.basic-info dd > span').allTextContents(), Array(4).fill('—'))
    const value = (name) => panel.getByText(name, { exact: true }).locator('+ dd')
    await value('Nonzero samples')
      .filter({ hasText: /^[1-9]/ })
      .waitFor()
    // Frames can arrive before device enumeration finishes and input timing is published.
    await value('Input · ms').filter({ hasText: /^\d+$/ }).waitFor()
    await value('Peak').filter({ hasText: /[1-9]/ }).waitFor()
    const sample = await panel
      .locator('.diag dl div')
      .evaluateAll((rows) =>
        Object.fromEntries(
          rows.map((row) => [row.querySelector('dt').innerText, row.querySelector('dd').innerText]),
        ),
      )
    assert.equal(sample['Last microphone request'], 'Granted')
    assert.equal(sample['Audio track'], 'Live')
    assert.ok(Number(sample['Sample rate · Hz']) > 0 && Number(sample['Analysis windows']) > 0)
    assert.ok(Number(sample.Peak) > 0 && Number(sample['Input · ms']) >= 0)
    assert.equal(sample['Server audio evidence'], 'Unknown')
    assert.equal(sample['Server subscription evidence'], 'Unknown')
    assert.equal(sample.Publication, '—')
    assert.match(await panel.locator('.diag > p').first().innerText(), /Chrome.*RTC .*RTM /s)
    await observe(page, dir, 'F29-local', sample)
    await button('Close').click()
    await button('End test').click()
    await page.waitForFunction(
      () => window.inputs.length && window.inputs.every((t) => t.readyState === 'ended'),
    )
    await button('Diagnostics').click()
    assert.equal(await value('Audio track').innerText(), 'Off')
    const ended = await page.evaluate(() => window.inputs.map((t) => t.readyState))
    await observe(page, dir, 'F08-stopped', {
      configured,
      enabled,
      ended,
      nonzero: sample['Nonzero samples'],
      unexpected,
    })
    await button('Close').click()
    await changeInputs(page, dir)
    await checkLevel(page, dir)
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException('', 'NotAllowedError')
      }
    })
    await button('Test microphone').click()
    await page.getByRole('alert').filter({ hasText: 'Microphone permission denied' }).waitFor()
    await observe(page, dir, 'F08-denied', { alert: await page.getByRole('alert').innerText() })
    assert.deepEqual(unexpected, [])
  } finally {
    pending.resolve()
    await page.close()
  }
}
