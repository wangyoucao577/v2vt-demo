import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const desktop = { width: 1320, height: 834 }
const mobile = { width: 390, height: 844 }
const title = 'Live translation · TingYi'

export async function checkDefaultLanguage(browser, url, screenshots) {
  for (const [locale, viewport] of [
    ['zh-CN', desktop],
    ['zh-CN', mobile],
    ['en-US', desktop],
  ]) {
    const isMobile = viewport === mobile
    const name = 'F01-' + locale + (isMobile ? '-mobile' : '-desktop')
    const ctx = await browser.newContext({
      locale,
      viewport,
      isMobile,
      hasTouch: isMobile,
      serviceWorkers: 'block',
    })
    try {
      const unexpected = []
      await ctx.routeWebSocket('**/*', (socket) => {
        unexpected.push('websocket')
        return socket.close()
      })
      await ctx.route('**/*', (route) => {
        const { origin, pathname } = new URL(route.request().url())
        if (origin === url && (pathname === '/' || pathname.startsWith('/assets/'))) return route.continue()
        if (origin === url && pathname === '/api/config')
          return route.fulfill({
            json: {
              configured: true,
              provider: true,
              enabled: true,
              pairs: [
                ['auto', 'zh-CN'],
                ['en-US', 'zh-CN'],
              ],
            },
          })
        unexpected.push(origin === url ? 'unexpected local request' : 'external request')
        return route.abort()
      })
      const page = await ctx.newPage()
      page.setDefaultTimeout(5000)
      page.on('pageerror', () => unexpected.push('page error'))
      await page.addInitScript(() => {
        const first = {
          locale: navigator.language,
          preference: localStorage.getItem('tingyi.ui'),
          micCalls: 0,
        }
        window.firstVisit = first
        navigator.mediaDevices.getUserMedia = async () => {
          first.micCalls++
          throw new DOMException('Microphone disabled for first visit', 'NotAllowedError')
        }
        // Observe the HTML shell and the first React heading before later updates can hide a wrong default.
        const observer = new MutationObserver(() => {
          if (document.title && !first.title) {
            first.title = document.title
            first.lang = document.documentElement.lang
          }
          const heading = document.querySelector('h1')
          if (heading) {
            first.heading = heading.textContent
            observer.disconnect()
          }
        })
        observer.observe(document, { childList: true, subtree: true })
      })

      await page.goto(url)
      await page.getByText('Allow microphone access when prompted.', { exact: true }).waitFor()
      const visible = (selector) => page.locator(selector).filter({ visible: true }).allInnerTexts()
      const home = {
        lang: await page.locator('html').getAttribute('lang'),
        title: await page.title(),
        heading: await visible('h1'),
        controls: await visible('.empty button, .actions button'),
        status: await visible('.status'),
        display: await visible('.toggle'),
        original: await page.getByLabel('Original', { exact: true }).isChecked(),
        translation: await page.getByLabel('Translation', { exact: true }).isChecked(),
        textSize: await page.getByLabel('Text size').locator('option:checked').textContent(),
        direction: await visible('.lang span'),
        source: await page.getByLabel('Source language').getAttribute('value'),
        target: await page.getByLabel('Target language').getAttribute('value'),
      }
      if (screenshots) await page.screenshot({ path: resolve(screenshots, name + '.png') })
      if (isMobile) await page.getByRole('button', { name: 'Open menu' }).click()
      const nav = page.getByRole('navigation', { name: 'History' })
      await nav.waitFor()
      const menu = {
        labels: await visible('nav .current, nav .history-label b, nav .navbottom button'),
        languageShortcuts: await nav.locator('.locale').count(),
      }
      const first = await page.evaluate(() => window.firstVisit)
      if (screenshots) {
        if (isMobile) await page.screenshot({ path: resolve(screenshots, name + '-menu.png') })
        const data = { browser: browser.version(), viewport, first, home, menu, unexpected }
        await writeFile(resolve(screenshots, name + '.json'), JSON.stringify(data, null, 2), { mode: 0o600 })
      }
      assert.match(first.lang, /^en(-US)?$/)
      assert.equal(first.locale, locale)
      assert.equal(first.preference, null)
      assert.equal(first.title, title)
      assert.equal(first.heading, 'Ready to translate')
      assert.equal(first.micCalls, 0)
      assert.deepEqual(home, {
        lang: 'en-US',
        title,
        heading: ['Ready to translate'],
        controls: ['Test microphone', 'Start Translation'],
        status: ['Microphone off'],
        display: ['Original', 'Translation'],
        original: true,
        translation: true,
        textSize: 'Small · 85%',
        direction: ['English (US)', 'Chinese (Simplified)'],
        source: 'en-US',
        target: 'zh-CN',
      })
      assert.deepEqual(menu, {
        labels: isMobile
          ? ['Live translation', 'History', 'Diagnostics', 'Settings']
          : ['Live translation', 'History', 'Settings'],
        languageShortcuts: 0,
      })
      await nav.getByRole('button', { name: 'Settings', exact: true }).click()
      const settings = page.getByRole('dialog')
      assert.equal(await settings.getByLabel('Interface language').inputValue(), 'en-US')
      assert.equal(await settings.locator('.locale span').innerText(), 'English')
      await settings.getByRole('button', { name: 'Close', exact: true }).click()
      if (!isMobile) {
        const original = page.getByLabel('Original', { exact: true })
        const size = page.getByLabel('Text size')
        await original.uncheck()
        await size.selectOption({ label: 'Standard · 100%' })
        await page.reload()
        await page.getByText('Allow microphone access when prompted.', { exact: true }).waitFor()
        assert.equal(await original.isChecked(), false)
        assert.equal(await size.locator('option:checked').textContent(), 'Standard · 100%')
        assert.equal(await page.getByLabel('Translation', { exact: true }).isChecked(), true)
      }
      assert.deepEqual(unexpected, [])
      console.log(name, 'first visit checked')
    } catch (error) {
      throw new Error(name + ': ' + error.message, { cause: error })
    } finally {
      await ctx.close()
    }
  }
}
