import { test } from 'node:test'
import assert from 'node:assert/strict'
import { languageCodes, matchesLanguage, validDirection, languageLabel } from '../src/languages.ts'
import { joinBody } from '../worker/stt-body.ts'

test('both engines use the same single-source, single-target language catalog', () => {
  assert.equal(new Set(languageCodes).size, 147)
  for (const code of languageCodes) {
    assert.ok(validDirection('auto', code))
    assert.ok(!validDirection(code, 'auto'))
    assert.ok(!validDirection(code, code))
    assert.ok(matchesLanguage(code, code))
    for (const zh of [true, false]) assert.ok(matchesLanguage(code, languageLabel(code, zh)))
  }
  assert.ok(!validDirection('constructor', 'zh-CN'))
  assert.ok(!validDirection(['en-US'], 'zh-CN'))
  assert.ok(!validDirection('en-US', 'xx-YY'))
  assert.ok(matchesLanguage('zh-CN-sichuan', '四川'))
  assert.ok(matchesLanguage('zh-CN-sichuan', 'ZH_cn_SICHUAN'))
  assert.ok(matchesLanguage('zh-HK', 'Cantonese'))
  assert.ok(matchesLanguage('zh-HK', '粤语'))
  const request = joinBody({
    channel: 'sample',
    bot: 2,
    uid: 1,
    source: 'zh-CN-sichuan',
    target: 'fr-FR',
  })
  assert.deepEqual(request.languages, ['zh-CN-sichuan'])
  assert.deepEqual(request.translateConfig.languages, [{ source: 'zh-CN-sichuan', target: ['fr-FR'] }])
})
