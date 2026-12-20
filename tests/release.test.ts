import { test } from 'node:test'
import assert from 'node:assert/strict'
import { restorePrevious, verifyRelease } from '../tools/release-checks.ts'

const html = '<title>TingYi</title><script src="/assets/a.js"></script><link href="/assets/b.css">'
const assets = new Map([
  ['/assets/a.js', 'init()'],
  ['/assets/b.css', 'body{}'],
  ['/assets/lazy.js', 'load()'],
])
const build = {
  html,
  assets: [...assets.keys()],
  readAsset: async (file: string) => Buffer.from(assets.get(file)!),
}
type Probe = Parameters<typeof verifyRelease>[0]
const healthy: Probe = async (path, authenticated, method) => {
  if (path === '/api/config') assert.equal(method, 'POST')
  if (!authenticated || path === '/api/config') return new Response(null, { status: 403 })
  if (path === '/api/health') return Response.json({ ok: true, version: 'new' })
  if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
  return new Response(assets.get(path), {
    headers: { 'content-type': path.endsWith('.css') ? 'text/css' : 'text/javascript' },
  })
}
function replace(path: string, authenticated: boolean, response: Response): Probe {
  return (url, auth, method) =>
    url === path && auth === authenticated ? Promise.resolve(response) : healthy(url, auth, method)
}

test('release checks accept a matching build with Access denial or a login redirect', async () => {
  await verifyRelease(healthy, 'new', build)
  const login = Response.redirect('https://example.cloudflareaccess.com/cdn-cgi/access/login/site', 302)
  await verifyRelease(replace('/', false, login), 'new', build)
  await verifyRelease(healthy, 'new') // No local copy of a prior release during rollback.
})

test('a stale version or failed HTML response cannot pass with the expected body', async () => {
  await assert.rejects(verifyRelease(healthy, 'old', build), /Unexpected version/)
  const malformed = replace('/api/health', true, Response.json(null))
  await assert.rejects(verifyRelease(malformed, 'new', build), /Unexpected version/)
  const failure = new Response(html, { status: 500, headers: { 'content-type': 'text/html' } })
  await assert.rejects(verifyRelease(replace('/', true, failure), 'new', build), /Document unavailable/)
  await assert.rejects(verifyRelease(healthy, 'new', { ...build, html: html + 'stale' }), /Document mismatch/)
})

test('entry assets must match the build, including type, bytes and presence', async () => {
  const script = { headers: { 'content-type': 'application/javascript' } }
  const swapped = replace('/assets/b.css', true, new Response('body{}', script))
  await assert.rejects(verifyRelease(swapped, 'new', build), /Asset unavailable/)
  const absent = replace('/assets/lazy.js', true, new Response(null, { status: 404 }))
  await assert.rejects(verifyRelease(absent, 'new', build), /Asset unavailable/)
  for (const content of ['', 'stale']) {
    const invalid = replace('/assets/a.js', true, new Response(content, script))
    await assert.rejects(verifyRelease(invalid, 'new', build), /Asset content mismatch/)
  }
  const missing = new Response(html.replace('b.css', 'b.js'), { headers: { 'content-type': 'text/html' } })
  await assert.rejects(verifyRelease(replace('/', true, missing), 'new'), /Missing script or stylesheet/)
})

test('check anonymous access to each entry asset and API, and reject unrelated redirects', async () => {
  for (const path of ['/', '/api/health', '/api/config', ...assets.keys()]) {
    await assert.rejects(
      verifyRelease(replace(path, false, new Response('public')), 'new', build),
      /Anonymous/,
    )
  }
  const redirect = Response.redirect('https://unrelated.invalid/', 302)
  await assert.rejects(verifyRelease(replace('/', false, redirect), 'new', build), /Anonymous/)
  await assert.rejects(
    verifyRelease(replace('/api/config', true, Response.json({})), 'new', build),
    /excessive/,
  )
})

test('rollback requires a known, distinct previous release and an unchanged deployment', async () => {
  const calls: string[] = []
  const rollback = (id: string) => calls.push(id)
  const verify = async () => {
    calls.push('verified')
  }
  for (const previous of [null, 'new']) {
    assert.equal(await restorePrevious(previous, 'new', () => 'new', rollback, verify), false)
  }
  await assert.rejects(
    restorePrevious('old', 'new', () => 'other', rollback, verify),
    /changed before/,
  )
  assert.deepEqual(calls, [])
  const versions = ['new', 'old']
  assert.ok(await restorePrevious('old', 'new', () => versions.shift()!, rollback, verify))
  assert.deepEqual(calls, ['old', 'verified'])
})

test('rollback cannot report success if verification fails or the restored version is replaced', async () => {
  const rollback = () => {}
  await assert.rejects(
    restorePrevious(
      'old',
      'new',
      () => 'new',
      rollback,
      async () => {
        throw Error('Health denied')
      },
    ),
    /Health denied/,
  )
  await assert.rejects(
    restorePrevious(
      'old',
      'new',
      () => 'new',
      rollback,
      async () => {},
    ),
    /no longer current/,
  )
})
