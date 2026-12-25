import assert from 'node:assert/strict'
import { observe } from './captions.mjs'

export async function checkSettings(browser, url, mockRoute, dir) {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  try {
    page.setDefaultTimeout(5000)
    await page.route('**/*', mockRoute)
    await page.route(
      url + '/api/config',
      (route) =>
        route.fulfill({
          json: { configured: false, enabled: false, provider: false, pairs: [['en-US', 'zh-CN']] },
        }),
      { times: 1 },
    )
    await page.route(url + '/api/probe', (route) => route.fulfill({ status: 503, json: {} }))
    await page.goto(url)
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    async function check(name, expected) {
      await dialog.getByText(expected, { exact: true }).waitFor()
      const editable = await dialog.locator('input, textarea, [contenteditable=true]').count()
      assert.equal(editable, 0)
      assert.ok(!/certificate|token|app id|secret|password/i.test(await dialog.innerText()))
      const controls = await dialog
        .locator('select')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))
      assert.deepEqual(controls, ['Interface language', 'Interface text size', 'Microphone'])
      await observe(page, dir, 'F31-settings-' + name, { editable, controls, status: expected })
    }
    const settings = page.getByRole('button', { name: 'Settings', exact: true })
    await settings.click()
    await check('preview', 'Translation is not configured. You can still test the microphone.')
    await page.reload()
    await settings.click()
    await check('configured', 'Configured')
    await dialog.getByRole('button', { name: 'Check connection' }).click()
    await check('failed', 'Check failed')
    assert.equal(await dialog.getByRole('button', { name: 'Sign out' }).count(), 0)
    await page.route(url + '/api/config', (route) =>
      route.fulfill({
        json: { configured: false, enabled: false, github: true, pairs: [['en-US', 'zh-CN']] },
      }),
    )
    let signedOut = false
    await page.route(url + '/auth/logout', (route) => {
      const headers = route.request().headers()
      signedOut = route.request().method() === 'POST' && headers.origin === url && headers['x-tingyi'] === '1'
      return route.fulfill({ status: 204 })
    })
    await page.reload()
    await settings.click()
    await page.route(url + '/', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<h1>Signed out</h1>' }),
    )
    await dialog.getByRole('button', { name: 'Sign out' }).click()
    await page.getByText('Signed out').waitFor()
    assert.ok(signedOut)
  } finally {
    await page.close()
  }
}
