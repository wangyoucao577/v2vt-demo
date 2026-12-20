import assert from 'node:assert/strict'
import { observe } from './captions.mjs'

export async function watchLocks(page) {
  await page.addInitScript(() => {
    const request = navigator.wakeLock.request.bind(navigator.wakeLock)
    window.locks = []
    window.denials = 0
    navigator.wakeLock.request = async (type) => {
      if (window.rejectLock) {
        window.denials++
        throw new DOMException('Denied in fixture', 'NotAllowedError')
      }
      const lock = await request(type)
      window.locks.push(lock)
      return lock
    }
  })
}

export async function exerciseLock(page, dir) {
  const state = (title) => page.locator('.wake[title="' + title + '"]').waitFor()
  await state('Screen awake')
  await page.evaluate(() => window.locks[0].release())
  await state('Screen may lock')
  await page.evaluate(() => {
    window.rejectLock = true
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForFunction(() => window.denials === 1)
  await state('Screen may lock')
  await observe(
    page,
    dir,
    'F26-denied',
    await page.evaluate(() => ({
      released: window.locks[0].released,
      denials: window.denials,
      title: document.querySelector('.wake').title,
    })),
  )
  await page.evaluate(() => {
    window.rejectLock = false
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await state('Screen awake')
  const locks = await page.evaluate(() =>
    window.locks.map((lock) => ({
      native: lock instanceof WakeLockSentinel,
      type: lock.type,
      released: lock.released,
    })),
  )
  await observe(page, dir, 'F26-reacquired', locks)
  assert.deepEqual(locks, [
    { native: true, type: 'screen', released: true },
    { native: true, type: 'screen', released: false },
  ])
}

export async function checkReleased(page, dir) {
  await page.waitForFunction(() => window.locks.every((lock) => lock.released))
  const released = await page.evaluate(() => window.locks.map((lock) => lock.released))
  await observe(page, dir, 'F26-ended', released)
  assert.deepEqual(released, [true, true])
  assert.equal(await page.locator('.wake').count(), 0)
}
