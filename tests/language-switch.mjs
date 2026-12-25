import { chooseLanguage } from './selection.mjs'
import { changeLanguage } from './interface-language.mjs'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const texts = (root, selector) => root.locator(selector).filter({ visible: true }).allInnerTexts()

async function capture(page, dir, name, data) {
  if (!dir) return
  const path = resolve(dir, 'F02-' + name)
  await page.screenshot({ path: path + '.png' })
  await writeFile(path + '.json', JSON.stringify(data, null, 2), { mode: 0o600 })
}

export async function checkLanguageSwitch(browser, url, mockRoute, dir) {
  for (const mobile of [false, true]) {
    const name = mobile ? 'mobile' : 'desktop'
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1320, height: 834 }
    const page = await browser.newPage({
      locale: 'zh-CN',
      viewport,
      isMobile: mobile,
      hasTouch: mobile,
      serviceWorkers: 'block',
    })
    try {
      const errors = []
      page.setDefaultTimeout(5000)
      page.on('pageerror', (e) => errors.push(e.message))
      await page.route('**/*', mockRoute)
      await page.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = async () => {
          throw new DOMException('', 'NotAllowedError')
        }
      })
      await page.goto(url)
      await page.getByText('Allow microphone access when prompted.').waitFor()
      const originalDocument = await page.evaluateHandle(() => document)
      const direction = mobile ? ['auto', 'zh-CN'] : ['en-US', 'ja-JP']
      await chooseLanguage(page, mobile ? 'Source language' : 'Target language', mobile ? 'auto' : 'ja-JP')
      await button(page, 'Test microphone').click()
      const alert = page.getByRole('alert')
      await alert.filter({ hasText: 'Microphone permission denied' }).waitFor()
      const dialog = page.getByRole('dialog')
      const nav = page.getByRole('navigation')
      await changeLanguage(page, 'zh-CN')
      if (mobile) await button(page, '打开菜单').click()
      assert.equal(await nav.locator('.locale').count(), 0)
      const menu = await texts(
        nav,
        '.current, .history-label b, .no-history, .navbottom button, .locale span',
      )
      await capture(page, dir, name + '-menu', { menu })
      assert.deepEqual(menu, [
        '实时同传', '历史记录', '本机暂无记录', ...(mobile ? ['诊断'] : []), '设置',
      ])
      if (mobile) await button(dialog, '关闭').click()

      const checkHome = async (lang) => {
        const zh = lang === 'zh-CN'
        await page.locator('html[lang="' + lang + '"]').waitFor()
        const home = {
          lang: await page.locator('html').getAttribute('lang'),
          title: await page.title(),
          controls: await texts(page, '.toggle, h1, .empty button, .status, .actions button'),
          direction: await page.locator('.direction .lang').evaluateAll((nodes) => nodes.map((n) => n.value)),
          labels: await texts(page, '.lang span'),
          error: await alert.innerText(),
          sameDocument: await originalDocument.evaluate((doc) => doc === document),
        }
        await capture(page, dir, name + '-' + lang, { viewport, ...home })
        assert.equal(home.sameDocument, true)
        assert.equal(home.title, zh ? '实时同传 · TingYi' : 'Live translation · TingYi')
        assert.deepEqual(
          home.controls,
          zh
            ? ['原文', '译文', '准备就绪', '测试麦克风', '麦克风已关闭', '开始同传']
            : [
                'Original',
                'Translation',
                'Ready to translate',
                'Test microphone',
                'Microphone off',
                'Start Translation',
              ],
        )
        assert.deepEqual(home.direction, direction)
        const source = mobile ? ['Auto', '自动识别'] : ['English (US)', '英语（美国）']
        const target = mobile ? ['Chinese (Simplified)', '中文（简体）'] : ['Japanese', '日语']
        assert.deepEqual(home.labels, zh ? [source[1], target[1]] : [source[0], target[0]])
        assert.match(
          home.error,
          zh
            ? /请求麦克风权限 · 麦克风权限被拒绝，请检查站点权限。/
            : /Requesting microphone · Microphone permission denied\. Check site access\./,
        )
      }
      await checkHome('zh-CN')
      await button(page, '设置').click()
      await dialog.getByLabel('界面语言').waitFor()
      const headings = () => texts(dialog, 'h2, h3, .locale span')
      const before = await headings()
      await dialog.getByLabel('界面语言').selectOption('en-US')
      await dialog.getByLabel('Interface language').waitFor()
      const after = await headings()
      await capture(page, dir, name + '-settings', { before, after })
      assert.deepEqual(before, ['设置', '界面语言', '简体中文', '界面字号', '同传引擎', '麦克风', '服务连接', '隐私'])
      assert.deepEqual(after, [
        'Settings',
        'Interface language',
        'English',
        'Interface text size',
        'Translation engine',
        'Microphone',
        'Service connection',
        'Privacy',
      ])
      await button(dialog, 'Close').click()
      await checkHome('en-US')
      assert.deepEqual(errors, [])
      console.log('F02', name, 'language round trip checked')
    } finally {
      await page.close()
    }
  }
}

export async function checkDiagnosticLanguage(page, dir, lang) {
  const zh = lang === 'zh-CN'
  const panel = page.getByRole('dialog', { name: zh ? '诊断' : 'Diagnostics' })
  await panel.waitFor()
  const expected = zh
    ? { 发布状态: '已发布', 订阅状态: '已订阅', 远端状态: '运行中', 停止依据: '未确认' }
    : { Publication: 'Published', Subscription: 'Active', Agent: 'running', 'Stop evidence': 'Unconfirmed' }
  const metric = (label) => panel.getByText(label, { exact: true }).locator('+ dd')
  const remote = metric(zh ? '远端状态' : 'Agent')
  await remote.filter({ hasText: zh ? '运行中' : 'running' }).waitFor()
  const values = {}
  for (const label of Object.keys(expected)) values[label] = await metric(label).innerText()
  if (dir) await remote.scrollIntoViewIfNeeded()
  await capture(page, dir, 'diagnostics-' + lang, values)
  assert.deepEqual(values, expected)
}

export async function checkHistoryLanguage(page, dir) {
  await page.locator('.history-top').waitFor()
  const original = await page.evaluateHandle(() => document)
  // Offscreen articles use content-visibility: auto. Compare all stored text and render both ends.
  const rows = page.locator('[data-side=translation]')
  const captions = await rows.allTextContents()
  assert.equal(captions.length, 9)
  assert.ok(captions.every((text) => text.trim()))
  async function checkCaptions() {
    assert.deepEqual(await rows.allTextContents(), captions)
    for (const index of [captions.length - 1, 0]) {
      const row = rows.nth(index)
      await row.scrollIntoViewIfNeeded()
      await row.waitFor({ state: 'visible' })
      assert.equal(await row.innerText(), captions[index])
    }
  }
  await checkCaptions()
  for (const lang of ['en-US', 'zh-CN']) {
    const zh = lang === 'zh-CN'
    await changeLanguage(page, lang)
    await page.locator('html[lang="' + lang + '"]').waitFor()
    const date = await page.locator('.record strong').innerText()
    assert.match(date, zh ? /月.*日/ : /^[A-Z][a-z]{2} \d+/)
    assert.ok((await page.locator('.history-top b').innerText()).startsWith(date))
    await checkCaptions()
    await button(page, zh ? '删除记录' : 'Delete record').click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    const prompt = await texts(dialog, 'h2, p, .group button')
    await capture(page, dir, 'history-' + lang, { date, prompt, captions })
    assert.deepEqual(
      prompt,
      zh
        ? ['删除这条本机记录？', '此浏览器中的这条记录将被永久删除。', '取消', '删除']
        : [
            'Delete this local record?',
            'This permanently deletes the text from this browser.',
            'Cancel',
            'Delete',
          ],
    )
    await button(dialog, zh ? '取消' : 'Cancel').click()
    assert.equal(await original.evaluate((doc) => doc === document), true)
  }
}
