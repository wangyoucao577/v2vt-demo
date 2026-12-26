import { checkVocabulary } from './vocabulary.mjs'
import { checkSidebar } from './sidebar.mjs'
import { changeLanguage } from './interface-language.mjs'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { checkDefaultLanguage } from './default-language.mjs'
import { checkBilingual, checkDisplay, checkQuietAutoSave, checkSizes, observe } from './captions.mjs'
import { checkCaptionLayout, checkParagraphs, checkStableParagraphs, checkGroupingChoices } from './caption-layout.mjs'
import { checkDirectionPreference, checkLanguagePreference } from './preferences.mjs'
import { chooseLanguage, checkSource, checkTarget } from './selection.mjs'
import { checkParagraphScrolling, checkScrolling } from './scrolling.mjs'
import { checkRecordActions } from './record-actions.mjs'
import { checkSettings } from './settings.mjs'
import { checkGapRecovery } from './gap-recovery.mjs'
import { checkStartupFailures } from './sdk-startup.mjs'
import { checkSttIntegration } from './stt-integration.mjs'
import { checkStartRecovery } from './start-recovery.mjs'
import { checkStartRequest } from './start-request.mjs'
import { checkSttDemo } from './stt-browser.mjs'
import { checkLocalInput } from './local-input.mjs'
import { checkDesktopLayout, checkMobileLayout } from './layout.mjs'
import { checkLanguageSwitch, checkHistoryLanguage, checkDiagnosticLanguage } from './language-switch.mjs'

const screenshots = process.env.TINGYI_SCREENSHOTS
if (screenshots) await mkdir(screenshots, { recursive: true, mode: 0o700 })
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
})
const ctx = await browser.newContext({
  permissions: ['microphone'],
  locale: 'zh-CN',
  viewport: { width: 1320, height: 834 },
})
const url = 'http://127.0.0.1:' + (process.env.TEST_PORT || '4173')
const errors = []
const runs = new Map()
const calls = []
const events = []
const mockApp = 'ab'.repeat(16)
const mockChannel = 'local-test-' + 'x'.repeat(25)
const mockAgent = 'test-id-' + 'y'.repeat(50)
const rtc = `
const api={
  VERSION:'test',setLogLevel(){},disableLogUpload(){},checkSystemRequirements:()=>true,
  createClient:()=>({
    connectionState:'DISCONNECTED',
    on(event,fn){
      if(event==='stream-message') window.sendData=fn
      if(event==='token-privilege-will-expire') window.expireRtc=fn
      if(event==='connection-state-change')
        window.setRtcState=state=>{this.connectionState=state;fn(state)}
    },
    removeAllListeners(){window.setRtcState=window.sendData=window.expireRtc=undefined},
    async join(){window.setRtcState('CONNECTING');window.setRtcState('CONNECTED')},
    async publish(){this.started=performance.now()},async unpublish(){},async renewToken(){window.renewedRtc=true},
    async leave(){if(window.setRtcState)window.setRtcState('DISCONNECTED')},getLocalAudioStats(){
      const ms=performance.now()-this.started
      return {sendBytes:Math.floor(2*ms),sendBitrate:16000,sendPackets:Math.floor(ms/20)}
    }
  }),
  createCustomAudioTrack:({mediaStreamTrack})=>({close:()=>mediaStreamTrack.stop()})
}`
const rtm = `
const api={RTM:class {
  listeners={}
  addEventListener(k,f){this.listeners[k]=f}
  removeEventListener(k){delete this.listeners[k]}
  async login(){}
  async renewToken(){}
  async subscribe(channel){
    window.setLinkState=currentState=>this.listeners.linkState?.({currentState})
    const say=window.sendCaption=(id,original,text,final=true)=>this.listeners.message?.({
        publisher:'1234',channelName:channel,message:JSON.stringify({
          object:original?'user.transcription':'user.translation',user_id:'12',stream_id:1,
          turn_id:id,text,final,language:original?'en-US':'zh-CN'
        })})
    window.deliver=(n=4)=>{
      const data=[
        ['We had a simple question. How far can a bee fly on a single trip?','我们想弄清楚一个简单的问题。蜜蜂一次能飞多远？'],
        ['We put a tiny tag on each bee and followed it from the hive to the orchard.','我们给每只蜜蜂贴上标签，跟着它从蜂巢一路飞到果园。'],
        ['Some bees flew over two kilometers just to reach a patch of wildflowers.','有些蜜蜂为了找到一片野花，飞了两公里多。'],
        ['What surprised us most was the way they found their way home.','最让我们惊讶的是，它们竟然能找到回家的路。']]
      for(let i=n-1;i>=0;i--){
        const [a,b]=data[i%4]
        say(i,false,b);say(i,true,a.slice(0,4),false);say(i,true,a);say(i,false,b)
      }
      return Array.from({length:n},(_,i)=>data[i%data.length])
    }
    window.setLinkState('CONNECTED')
  }
  async logout(){window.deliver=window.sendCaption=window.setLinkState=undefined}
}}`

const mockRoute = async (route) => {
  const r = route.request()
  if (!r.url().startsWith(url + '/')) {
    events.push('outside')
    return route.abort()
  }
  const path = new URL(r.url()).pathname
  if (path.startsWith('/api/')) {
    const { id, source, target, epoch } = r.postDataJSON()
    const op = path.slice(5)
    calls.push(op)
    const run = runs.get(id)
    const ok = (data) => route.fulfill({ json: data })
    if (op === 'config') {
      const signedIn = r.frame().page() === p
      return ok({
        local: !signedIn,
        github: signedIn,
        appId: signedIn && new URL(r.url()).searchParams.has('diagnostics') ? mockApp : undefined,
        configured: true,
        provider: true,
        enabled: true,
        pairs: [
          ['en-US', 'zh-CN'],
          ['auto', 'zh-CN'],
          ['en-US', 'ja-JP'],
          ['ja-JP', 'zh-CN'],
          ['zh-CN', 'en-US'],
        ],
      })
    }
    if (op === 'probe') return ok({ http: 200, reason: 'LIST_AVAILABLE' })
    if (op === 'prepare' || op === 'resume' || op === 'renew') {
      if (op === 'prepare') runs.set(id, { id, source, target, phase: 'prepared', epoch: 1 })
      else if (op === 'resume') {
        assert.equal(epoch, run.epoch)
        run.epoch++
      }
      return ok({
        epoch: runs.get(id).epoch,
        uid: 12,
        channel: mockChannel,
        agent: 1234,
        rtc: 'unit',
        rtm: 'unit',
        appId: mockApp,
      })
    }
    if (op === 'start') {
      run.phase = 'running'
      run.agentId = mockAgent
    }
    if (op === 'stop') {
      run.phase = 'stopped'
      run.proof = 'Status query: STOPPED'
      run.confirmed = Date.now()
    }
    return run ? ok(run) : route.fulfill({ status: 404, json: {} })
  }
  if (/\/assets\/agora-rtm-/.test(path))
    return route.fulfill({
      contentType: 'text/javascript',
      body: '{' + rtm + ';window.AgoraRTM=api}',
    })
  if (/\/assets\/AgoraRTC_N-production-/.test(path))
    return route.fulfill({
      contentType: 'text/javascript',
      body: '{' + rtc + ';window.AgoraRTC=api}',
    })
  return route.continue()
}
await ctx.route('**/*', mockRoute)
await ctx.addInitScript(() => {
  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  window.mics = []
  navigator.mediaDevices.getUserMedia = async (opts) => {
    if (window.denied) throw new DOMException('', 'NotAllowedError')
    const stream = await original(opts)
    window.mics.push(...stream.getTracks())
    return stream
  }
})
const p = await ctx.newPage()
p.setDefaultTimeout(7500)
p.on('pageerror', (e) => errors.push(e.message))
const button = (name) => p.getByRole('button', { name, exact: true }).first()
// Only exercise the isolated page's clipboard.
await p.addInitScript(() => {
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      writeText: async (value) => {
        if (window.rejectCopy) throw new DOMException('', 'NotAllowedError')
        window.copiedReport = value
      },
    },
  })
})
async function checkBasicInfo(live, zh = false) {
  const panel = p.getByRole('dialog')
  const basic = panel.locator('section').first()
  await basic.getByRole('heading', { name: zh ? '基本信息' : 'Basic Info' }).waitFor()
  await basic.getByText(mockApp, { exact: true }).waitFor()
  const names = ['App ID', 'Agent ID', 'Channel', 'RTC / RTM UID']
  const values = live ? [mockApp, mockAgent, mockChannel, '12'] : [mockApp, '—', '—', '—']
  const copied = zh ? '已复制' : 'Copied'
  for (const [i, name] of names.entries()) {
    const field = zh && i === 2 ? '频道' : name
    const row = panel.getByText(field, { exact: true })
    assert.equal(await row.count(), 1)
    assert.equal(await row.locator('+ dd > span').textContent(), values[i])
    const key = basic.getByRole('button', { name: (zh ? '复制' : 'Copy ') + field, exact: true })
    assert.equal(await key.isDisabled(), values[i] === '—')
    if (values[i] === '—') continue
    await key.click()
    assert.equal(await p.evaluate(() => window.copiedReport), values[i])
    assert.equal(await key.getAttribute('title'), copied)
    assert.ok(await key.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return rect.width >= 44 && rect.left >= 0 && rect.right <= innerWidth
    }))
  }
  const all = basic.getByRole('button', { name: zh ? '全部复制' : 'Copy All', exact: true })
  await all.click()
  assert.equal(await p.evaluate(() => window.copiedReport), names.map((k, i) => k + ': ' + values[i]).join('\n'))
  assert.equal(await all.getAttribute('title'), copied)
  assert.ok(await basic.evaluate((el) => el.scrollWidth <= el.clientWidth))
  if (!live) {
    await basic.locator('button[title="Copy All"]').waitFor({ timeout: 4000 })
    await p.evaluate(() => (window.rejectCopy = true))
    await all.click()
    await basic.locator('button.copy-error').waitFor()
    await p.evaluate(() => (window.rejectCopy = false))
  }
}
const capture = async (name) => {
  if (screenshots) await p.screenshot({ path: resolve(screenshots, name + '.png') })
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
const main = p.locator('.workspace')
const expectCount = async (n) =>
  p.waitForFunction((n) => document.querySelectorAll('.reader article').length === n, n)
const size = async (width, height) => {
  await p.setViewportSize({ width, height })
  await pause(160)
  const shapes = await p.evaluate(() => {
    const out = []
    for (const el of document.querySelectorAll(
      'header,footer,.actions>button,.lang,.display,.direction,.toolbar,.status',
    )) {
      const r = el.getBoundingClientRect()
      if (!r.width) continue
      if (
        r.right > window.innerWidth + 1 ||
        r.left < -1 ||
        r.bottom > window.innerHeight + 1 ||
        el.scrollWidth > el.clientWidth + 2
      )
        out.push(el.className || el.tagName)
    }
    return out
  })
  assert.deepEqual(shapes, [], String(width) + 'x' + height + ' overflow ' + shapes)
}
try {
  await checkSttDemo(browser)
  await checkSttIntegration(browser, url, mockRoute)
  await checkStartRecovery(browser, url, mockRoute)
  await checkStartRequest(browser, url, mockRoute)
  await checkDefaultLanguage(browser, url, screenshots)
  await checkLanguageSwitch(browser, url, mockRoute, screenshots)
  await checkLanguagePreference(url, mockRoute, screenshots)
  await checkDirectionPreference(url, mockRoute, screenshots)
  await p.goto(url, { waitUntil: 'networkidle' })
  assert.equal(await p.locator('html').getAttribute('lang'), 'en-US')
  assert.equal(await p.evaluate(() => window.mics.length), 0)
  await button('Diagnostics').click()
  await checkBasicInfo(false)
  await button('Close').click()
  assert.equal(await p.getByText(mockApp, { exact: true }).count(), 0)
  assert.equal(await p.evaluate(() => window.mics.length), 0)
  await capture('desktop')
  assert.equal(await p.getByLabel('Target language').getAttribute('value'), 'zh-CN')
  await checkSource(p, screenshots)
  await checkTarget(p, screenshots)
  await checkDesktopLayout(p, screenshots, false)
  for (const [w, h] of [
    [390, 844],
    [320, 568],
    [844, 390],
    [667, 375],
    [768, 1024],
    [1024, 768],
    [1100, 760],
  ]) {
    await size(w, h)
    if (w === 390) await capture('mobile')
  }
  await size(1320, 834)
  await button('Test microphone').click()
  await p.getByText('Local microphone test', { exact: true }).waitFor()
  await button('End test').click()
  await p.waitForFunction(() => window.mics.every((t) => t.readyState === 'ended'))
  assert.deepEqual([...new Set(calls)], ['config'])
  await chooseLanguage(p, 'Target language', 'ja-JP')
  await p.reload({ waitUntil: 'networkidle' })
  assert.equal(await p.getByLabel('Target language').getAttribute('value'), 'ja-JP')
  await chooseLanguage(p, 'Target language', 'zh-CN')
  await button('Start Translation').click()
  await p.waitForFunction(() => window.deliver !== undefined)
  await p.evaluate(() => window.deliver())
  await expectCount(4)
  await checkDisplay(p, screenshots)
  await checkBilingual(p, screenshots)
  await checkSizes(p, screenshots)
  await checkDesktopLayout(p, screenshots, true)
  await capture('desktop-live')
  assert.equal(await p.locator('[data-side=original]').count(), 9)
  await button('Diagnostics').click()
  await checkDiagnosticLanguage(p, screenshots, 'en-US')
  await p.setViewportSize({ width: 320, height: 568 })
  await checkBasicInfo(true)
  await p.setViewportSize({ width: 1320, height: 834 })
  await button('Close').click()
  await changeLanguage(p, 'zh-CN')
  await button('结束同传').waitFor()
  assert.equal(calls.filter((x) => x === 'start').length, 1)
  await button('诊断').click()
  await checkDiagnosticLanguage(p, screenshots, 'zh-CN')
  await checkBasicInfo(true, true)
  const metric = (label) => p.getByRole('dialog').getByText(label, { exact: true }).locator('+ dd')
  const timing = {}
  for (const label of ['消息数', '原文定稿', '译文定稿', '入会 · ms', '订阅 · ms', '最近有效字幕时间']) {
    timing[label] = await metric(label).innerText()
    assert.notEqual(timing[label], '—')
  }
  assert.match(timing['最近有效字幕时间'], /\d+:\d+:\d+/)
  await observe(p, screenshots, 'F29-transport', timing)
  await button('复制诊断报告').click()
  await p.locator('p[role=status]').filter({ hasText: /^已复制$/ }).waitFor()
  const copied = await p.evaluate(() => window.copiedReport)
  const reportDownload = p.waitForEvent('download')
  await button('下载诊断报告').click()
  const download = await reportDownload
  const stream = await download.createReadStream()
  let exported = ''
  for await (const chunk of stream) exported += chunk.toString()
  const { stats } = JSON.parse(exported)
  assert.ok(stats.messages > 0)
  assert.equal(stats.publication, 'Published')
  assert.equal(stats.subscription, 'Active')
  assert.equal(stats.remote, 'running')
  assert.equal(stats.stopProof, 'Unconfirmed')
  const fields = []
  for (const raw of [copied, exported]) {
    assert.ok(!raw.includes(mockApp) && !/蜜蜂|orchard|local-test|test-id|Fake Default|Bearer|Certificate/i.test(raw))
    const data = JSON.parse(raw)
    for (const key of ['appId', 'uid', 'agent', 'channel', 'reason']) assert.ok(!Object.hasOwn(data.stats, key))
    assert.ok(data.stats.messages > 0 && data.events.length > 0)
    fields.push({
      keys: Object.keys(data).sort(),
      messages: data.stats.messages,
      publication: data.stats.publication,
    })
  }
  assert.deepEqual(fields[0], fields[1])
  await observe(p, screenshots, 'F30-export', { copy: fields[0], download: fields[1] })
  await download.delete()
  await p.keyboard.press('Escape')
  await p.getByLabel('原文', { exact: true }).uncheck()
  await p.getByLabel('译文', { exact: true }).uncheck()
  await button('显示译文').waitFor()
  await p.evaluate(() => window.deliver(9))
  await button('显示译文').click()
  await expectCount(9)
  await p.getByLabel('字幕字号').selectOption('2')
  await p.locator('.reader').evaluate((e) => {
    e.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true }))
    e.scrollTop = 0
  })
  await button('回到最新').click()
  for (const [w, h] of [
    [390, 844],
    [320, 568],
    [844, 390],
    [667, 375],
    [768, 1024],
    [1024, 768],
    [1100, 760],
  ]) {
    await size(w, h)
    assert.equal(await button('回到最新').count(), 0)
    if (w === 390) await capture('mobile-live')
    if (w === 844) await capture('landscape')
  }
  await size(1320, 834)
  await p.reload({ waitUntil: 'networkidle' })
  await p.waitForFunction(() => document.querySelector('.status')?.textContent === '正在收音')
  assert.ok(calls.includes('resume'))
  assert.equal(calls.filter((x) => x === 'start').length, 1)
  await expectCount(9)
  await button('结束同传').click()
  await button('开始同传').waitFor()
  await p.waitForFunction(() => window.mics.every((t) => t.readyState === 'ended'))
  await p.locator('.record').first().click()
  await checkHistoryLanguage(p, screenshots)
  await button('删除记录').click()
  await button('删除').click()
  await p.waitForFunction(() => !document.querySelector('.record'))
  await button('设置').click()
  await button('检查连接').click()
  await p.getByText('连接已验证', { exact: true }).waitFor()
  await p.locator('.panel').getByText('诊断', { exact: true }).click()
  await capture('diagnostics')
  await button('关闭').click()
  await p.evaluate(() => (window.denied = true))
  await button('测试麦克风').click()
  await p.getByRole('alert').waitFor()
  assert.match(await p.getByRole('alert').innerText(), /权限/)
  await checkQuietAutoSave(browser, url, mockRoute)
  await checkCaptionLayout(browser, url, mockRoute, screenshots)
  await checkParagraphs(browser, url, mockRoute, screenshots)
  await checkStableParagraphs(browser, url, mockRoute, screenshots)
  await checkGroupingChoices(browser, url, mockRoute, screenshots)
  await checkScrolling(browser, url, mockRoute, screenshots)
  await checkParagraphScrolling(browser, url, mockRoute, screenshots)
  await checkMobileLayout(browser, url, mockRoute, screenshots)
  await checkSidebar(browser, url, mockRoute)
  await checkVocabulary(browser, url, mockRoute)
  await checkSettings(browser, url, mockRoute, screenshots)
  await checkRecordActions(browser, url, mockRoute)
  await checkLocalInput(browser, url, screenshots)
  await checkStartupFailures(browser, url, mockRoute)
  await checkGapRecovery(browser, url, mockRoute)
  assert.equal(events.length, 0)
  assert.deepEqual(errors, [])
  console.log(
    'PASS · fake audio only, two locales, session takeover, layout, captions, history, permission and health checks',
    calls,
  )
} catch (e) {
  console.error(e.message, errors, calls, (await main.allInnerTexts()).join(' ').slice(0, 420))
  await capture('failure')
  process.exitCode = 1
} finally {
  await browser.close()
}
