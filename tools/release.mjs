import { execFileSync } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const { GITHUB_ACTIONS, GITHUB_REF, GITHUB_EVENT_NAME, GITHUB_SHA, SITE_HOST, HEALTH_ID, HEALTH_SECRET } =
  process.env
if (
  GITHUB_ACTIONS !== 'true' ||
  GITHUB_REF !== 'refs/heads/main' ||
  GITHUB_EVENT_NAME !== 'push' ||
  !GITHUB_SHA
)
  throw Error('Only the production main workflow can publish')
if (
  !process.env.CLOUDFLARE_ACCOUNT_ID ||
  !process.env.CLOUDFLARE_API_TOKEN ||
  !HEALTH_ID ||
  !HEALTH_SECRET ||
  !/^tingyi\.[a-z0-9-]+\.workers\.dev$/.test(SITE_HOST || '')
)
  throw Error('Production environment is incomplete')
const base = 'https://' + SITE_HOST
const cli = (...args) => {
  const { HEALTH_ID, HEALTH_SECRET, ...env } = process.env
  return execFileSync(resolve('node_modules/.bin/wrangler'), args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
    encoding: 'utf8',
    timeout: 120000,
  })
}
const deployed = () => {
  const versions = JSON.parse(cli('deployments', 'list', '--json')).at(-1)?.versions
  if (!versions?.length) return null
  if (versions.length !== 1 || versions[0].percentage !== 100) throw Error('Unexpected split deployment')
  return versions[0].version_id
}
async function check(path, authenticated, method = 'GET') {
  const headers = authenticated
    ? { 'CF-Access-Client-Id': HEALTH_ID, 'CF-Access-Client-Secret': HEALTH_SECRET }
    : {}
  if (method === 'POST')
    Object.assign(headers, { 'Content-Type': 'application/json', Origin: base, 'X-TingYi': '1' })
  return fetch(base + path, {
    headers,
    redirect: 'manual',
    method,
    body: method === 'POST' ? '{}' : undefined,
    signal: AbortSignal.timeout(8000),
  })
}
async function verify(version, expected) {
  const result = await check('/api/health', true)
  if (!result.ok) throw Error('Health denied')
  const data = await result.json()
  if (!data.ok || data.version !== version) throw Error('Unexpected version')
  const html = await (await check('/', true)).text()
  if (!html.includes('TingYi') || (expected && html !== expected)) throw Error('Document mismatch')
  const files = Array.from(html.matchAll(/(?:src|href)="(\/assets\/[\w.-]+\.(?:js|css))"/g), (m) => m[1])
  if (files.length < 2) throw Error('No built application')
  for (const file of files) {
    const asset = await check(file, true)
    if (!asset.ok || !/css|javascript/.test(asset.headers.get('content-type') || ''))
      throw Error('Asset verification failed')
    await asset.body?.cancel()
  }
  for (const path of ['/', '/api/health', files[0]]) {
    const r = await check(path, false)
    if (![301, 302, 303, 307, 308, 401, 403].includes(r.status))
      throw Error('Anonymous request was not blocked')
  }
  if ((await check('/api/config', true, 'POST')).status !== 403)
    throw Error('Health client has excessive permissions')
}
async function eventually(version, html) {
  for (let i = 0; i < 6; i++) {
    try {
      await verify(version, html)
      return
    } catch {
      if (i < 5) await wait(5000)
    }
  }
  throw Error('Verification failed')
}
let previous, release
try {
  previous = deployed()
  const expected = await readFile('dist/index.html', 'utf8')
  cli('deploy', '--keep-vars', '--message', GITHUB_SHA)
  release = deployed()
  if (!release || release === previous) throw Error('Version was not deployed')
  await eventually(release, expected)
  console.log('Production deployment verified.')
} catch {
  console.error('Release or health verification failed.')
  if (previous && release && release !== previous) {
    try {
      if (deployed() !== release) throw Error()
      cli('rollback', previous, '--yes', '--message', 'Failed health check')
      await eventually(previous)
      console.error('Previous version restored and verified.')
    } catch {
      console.error('Automatic rollback could not be confirmed. Inspect production immediately.')
    }
  }
  process.exitCode = 1
}
