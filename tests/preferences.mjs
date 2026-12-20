import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

// Reopen the same disposable profile in separate Chrome processes. Never seed storage.
async function withProfile(url, mockRoute, test) {
  const profile = await mkdtemp(join(tmpdir(), 'tingyi-profile-'))
  const unexpected = []
  async function launch(locale, visit) {
    const ctx = await chromium.launchPersistentContext(profile, {
      channel: 'chrome',
      headless: true,
      locale,
      serviceWorkers: 'block',
      args: ['--use-fake-device-for-media-stream'],
    })
    try {
      ctx.setDefaultTimeout(5000)
      ctx.on('weberror', (event) => unexpected.push(event.error().message))
      await ctx.route('**/*', mockRoute)
      await ctx.exposeBinding('unexpectedMic', () => unexpected.push('microphone'))
      await ctx.addInitScript((origin) => {
        if (location.origin !== origin) return
        navigator.mediaDevices.getUserMedia = async () => {
          await window.unexpectedMic()
          throw new DOMException('', 'NotAllowedError')
        }
        const observer = new MutationObserver(() => {
          const heading = document.querySelector('h1')
          if (!heading) return
          window.firstHeading = heading.textContent
          observer.disconnect()
        })
        observer.observe(document, { childList: true, subtree: true })
      }, url)
      async function open() {
        const page = await ctx.newPage()
        await page.goto(url)
        return page
      }
      await visit(await open(), open)
    } finally {
      await ctx.close()
    }
  }
  try {
    await test(launch)
    assert.deepEqual(unexpected, [])
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
}

export async function checkLanguagePreference(url, mockRoute, dir) {
  await withProfile(url, mockRoute, async (launch) => {
    async function check(page, step, locale, saved) {
      const lang = saved ?? 'en-US'
      const zh = lang === 'zh-CN'
      const heading = zh ? '准备就绪' : 'Ready to translate'
      await page.locator('html[lang="' + lang + '"]').waitFor()
      const actual = await page.evaluate(() => ({
        locale: navigator.language,
        saved: localStorage.getItem('tingyi.ui'),
        lang: document.documentElement.lang,
        title: document.title,
        firstHeading: window.firstHeading,
      }))
      actual.heading = await page.getByRole('heading', { level: 1 }).innerText()
      actual.selection = await page
        .getByRole('navigation')
        .getByLabel(zh ? '界面语言' : 'Interface language')
        .inputValue()
      if (dir) {
        const path = join(dir, 'F03-' + step)
        await page.screenshot({ path: path + '.png' })
        await writeFile(path + '.json', JSON.stringify(actual, null, 2), { mode: 0o600 })
      }
      assert.deepEqual(
        actual,
        {
          locale,
          saved,
          lang,
          title: zh ? '实时同传 · TingYi' : 'Live translation · TingYi',
          firstHeading: heading,
          heading,
          selection: lang,
        },
        step,
      )
    }
    await launch('en-US', async (page, open) => {
      await check(page, 'fresh', 'en-US', null)
      await page.getByLabel('Interface language').selectOption('zh-CN')
      await page.reload()
      await check(page, 'reload', 'en-US', 'zh-CN')
      await page.close()
      await check(await open(), 'new-tab', 'en-US', 'zh-CN')
    })
    await launch('en-US', async (page) => {
      await check(page, 'restart-zh', 'en-US', 'zh-CN')
      await page.getByRole('button', { name: '设置' }).click()
      await page.getByRole('dialog').getByLabel('界面语言').selectOption('en-US')
    })
    await launch('zh-CN', (page) => check(page, 'restart-en', 'zh-CN', 'en-US'))
    console.log('F03 language preference checked across reload, tab and Chrome restarts')
  })
}
