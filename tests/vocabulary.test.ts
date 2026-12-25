import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  emptyDraft,
  activeVocabulary,
  normalizeDraft,
  parseTerms,
  validVocabulary,
} from '../src/vocabulary.ts'
import { request } from '../worker/provider.ts'
import type { Run } from '../worker/lifecycle.ts'

const draft = {
  keywords: { enabled: true, text: '  WebRTC \r\n\nGitHub Actions\nWebRTC\nCafe\u0301\nCafé' },
  terms: { enabled: true, text: ' Agent = 智能体 \nAgent=智能体\nStream=流' },
  context: { enabled: true, text: ' An example meeting.  ' },
}
const words = ['WebRTC', 'GitHub Actions', 'Café']
const terms = [
  { source: 'Agent', target: '智能体' },
  { source: 'Stream', target: '流' },
]
test('personal vocabulary preserves phrases, normalizes whitespace and omits disabled or hidden fields', () => {
  const { fields } = normalizeDraft(draft, 'v2vt')
  assert.ok(fields)
  assert.equal(fields.keywords.text, words.join('\n'))
  assert.deepEqual(activeVocabulary(fields, 'stt'), { keywords: words })
  assert.deepEqual(activeVocabulary(fields, 'v2vt'), {
    keywords: words,
    terms,
    context: 'An example meeting.',
  })
  assert.equal(activeVocabulary(emptyDraft, 'stt'), undefined)
  assert.equal(
    activeVocabulary({ ...fields, keywords: { ...fields.keywords, enabled: false } }, 'stt'),
    undefined,
  )
  assert.equal(
    normalizeDraft({ ...draft, keywords: { text: '  ', enabled: true } }, 'stt').fields?.keywords
      .enabled,
    false,
  )
})
test('terms reject malformed and ambiguous entries without exposing glossary text', () => {
  for (const line of ['=word', 'Agent= ', 'Agent', 'Agent=助手']) {
    assert.deepEqual(parseTerms('Agent=智能体\n\n' + line), { errorLine: 3 })
  }
  assert.ok(validVocabulary({ terms }, 'v2vt'))
  assert.ok(!validVocabulary({ terms }, 'stt'))
  assert.ok(!validVocabulary({ context: 'sample' }, 'stt'))
  for (const invalid of [
    { terms: [{}] },
    { keywords: [1] },
    { keywords: 'bad' },
    [],
    { language: 'en-US' },
    { context: 0 },
  ])
    assert.ok(!validVocabulary(invalid, 'v2vt'))
})
test('both providers receive the exact selected direction and only relevant vocabulary at join', async (t) => {
  const run: Run = {
    id: 'example',
    channel: 'fixture',
    name: 'fixture',
    source: 'auto',
    target: 'ja-JP',
    uid: 11,
    agent: 22,
    phase: 'prepared',
    created: 0,
    heartbeat: 0,
  }
  const profile = JSON.stringify({ path: '/api/sample/v1/projects', properties: {} })
  const vocabulary = { keywords: words, terms, context: 'meeting' }
  const bodies: Record<string, any>[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)))
    return Response.json({ reason: 'PrivateWord' }, { status: 400 })
  })
  for (const engine of ['v2vt', 'stt'] as const) {
    const res = await request('join', { ...run, engine }, 'fixture', 'fixture', profile, vocabulary)
    assert.ok(res.rejected)
    assert.equal(res.reason, 'HTTP_400')
  }
  const props = bodies[0].properties
  assert.deepEqual(props.asr, { language: 'auto', keywords: words })
  assert.deepEqual(props.translation, { language: 'ja-JP', terms, context: 'meeting' })
  const stt = bodies[1]
  assert.deepEqual(stt.keywords, words)
  assert.deepEqual(stt.languages, ['auto'])
  assert.deepEqual(stt.translateConfig.languages, [{ source: 'auto', target: ['ja-JP'] }])
  assert.ok(!('terms' in stt) && !('context' in stt))
})
