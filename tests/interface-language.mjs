// Settings is the single entry point on both the persistent rail and the mobile drawer.
export async function openSettings(page) {
  const zh = (await page.locator('html').getAttribute('lang')) === 'zh-CN'
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const settings = button(zh ? '设置' : 'Settings')
  if (!(await settings.isVisible())) await button(zh ? '打开菜单' : 'Open menu').click()
  await settings.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel(zh ? '界面语言' : 'Interface language').waitFor()
  return dialog
}

export async function changeLanguage(page, lang) {
  if ((await page.locator('html').getAttribute('lang')) === lang) return
  const settings = await openSettings(page)
  await settings.locator('.locale select').selectOption(lang)
  await page.locator('html[lang="' + lang + '"]').waitFor()
  await settings.getByRole('button', { name: lang === 'zh-CN' ? '关闭' : 'Close', exact: true }).click()
}
