import { changeLanguage } from './interface-language.mjs'
import assert from 'node:assert/strict'

// Install after navigation, before starting the single translation under test.
// Compare track references, identifiers and caption text in the page, never in the report.
export async function watchTranslation(page, { live = false } = {}) {
  const calls = []
  const origin = new URL(page.url()).origin
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.origin === origin && /^\/api\/(prepare|resume|start|stop)$/.test(url.pathname))
      calls.push(url.pathname.slice(5))
  })
  const read = await page.evaluateHandle(() => {
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    const tracks = []
    navigator.mediaDevices.getUserMedia = async (options) => {
      const stream = await capture(options)
      tracks.push(...stream.getAudioTracks())
      return stream
    }
    const previous = new Map()
    let identity
    return () => {
      const stat = (key) => document.querySelector('[data-stat="' + key + '"]')?.textContent
      const id = sessionStorage.getItem('tyLast')
      const values = [id, stat('agent'), stat('channel'), stat('uid')]
      identity ??= values
      const rows = new Map()
      let pairs = 0
      for (const row of document.querySelectorAll('article')) {
        const key = row.dataset.segment + '/' + row.dataset.row
        const parts = [...row.querySelectorAll('p[data-final=true]')]
        if (parts.length === 2) pairs++
        for (const part of parts) rows.set(key + '/' + part.dataset.side, part.textContent)
      }
      const retained = [...previous].every(([key, text]) => rows.get(key) === text)
      for (const [key, text] of rows) previous.set(key, text)
      return {
        time: Date.now(),
        language: document.documentElement.lang,
        direction: Array.from(document.querySelectorAll('.direction .lang span'), (s) => s.textContent),
        sameRun: !!id && values.every((value, i) => value === identity[i]),
        hasIdentity: values.every((value) => value && value !== '—'),
        oneLiveTrack: tracks.length === 1 && tracks[0].readyState === 'live' && !tracks[0].muted,
        ended: tracks.length === 1 && tracks[0].readyState === 'ended',
        retained,
        pairs,
        frames: Number(stat('windows') || 0),
        nonzero: Number(stat('nonzero') || 0),
        bytes: Number(stat('bytes') || 0),
        connected:
          stat('publication') === 'Published' &&
          stat('subscription') === 'Active' &&
          stat('remote') === 'running' &&
          stat('gaps') === '0',
      }
    }
  })
  let previous
  const observations = []
  async function snapshot(language, expectProgress) {
    if (!live && expectProgress) {
      // Fixture captions arrive synchronously. Wait for the independent browser and mock RTC clocks.
      await page.waitForFunction(
        (last) => {
          const counter = (key) => Number(document.querySelector('[data-stat="' + key + '"]')?.textContent)
          return ['windows', 'nonzero', 'bytes'].every((key) => counter(key) > last[key])
        },
        { windows: previous?.frames ?? 0, nonzero: previous?.nonzero ?? 0, bytes: previous?.bytes ?? 0 },
      )
    }
    const state = await read.evaluate((get) => get())
    observations.push({ ...state, calls: [...calls] })
    assert.equal(state.language, language)
    assert.deepEqual(
      state.direction,
      language === 'en-US' ? ['English (US)', 'Chinese (Simplified)'] : ['英语（美国）', '中文（简体）'],
    )
    assert.deepEqual(calls, ['prepare', 'start'])
    assert.ok(state.sameRun && state.oneLiveTrack && state.retained && state.pairs > 0)
    assert.ok(state.hasIdentity && state.connected)
    assert.ok(state.frames > 0 && state.nonzero > 0 && state.bytes > 0)
    if (previous && expectProgress) {
      assert.ok(state.pairs > previous.pairs, 'No new final pair since the interface change')
      assert.ok(
        state.frames > previous.frames && state.nonzero > previous.nonzero && state.bytes > previous.bytes,
        'Capture or upload did not advance',
      )
    }
    previous = state
  }
  return {
    observations,
    async change(from, to) {
      await snapshot(from, true)
      await changeLanguage(page, to)
      await page.locator('html[lang="' + to + '"]').waitFor()
      await page
        .getByRole('button', { name: to === 'zh-CN' ? '结束同传' : 'Stop Translation', exact: true })
        .waitFor()
      await snapshot(to, false)
    },
    finish: () => snapshot('en-US', true),
    async checkStopped() {
      assert.deepEqual(calls, ['prepare', 'start', 'stop'])
      const state = await read.evaluate((get) => get())
      assert.ok(state.ended && state.sameRun && state.retained)
      observations.push({ ...state, calls: [...calls] })
    },
  }
}
