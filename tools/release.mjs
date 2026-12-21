import { execFileSync } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { resolve } from 'node:path'
import { readBuild, restorePrevious, verifyRelease } from './release-checks.ts'

const {
  GITHUB_ACTIONS,
  GITHUB_REF,
  GITHUB_EVENT_NAME,
  GITHUB_SHA,
  GITHUB_REPOSITORY_ID,
  SITE_HOST,
  HEALTH_ID,
  HEALTH_SECRET,
} = process.env
if (
  GITHUB_ACTIONS !== 'true' ||
  GITHUB_REF !== 'refs/heads/main' ||
  GITHUB_EVENT_NAME !== 'push' ||
  !GITHUB_SHA
)
  throw Error('Only the production main workflow can publish')
const legacy = !!(HEALTH_ID && HEALTH_SECRET)
if (
  !process.env.CLOUDFLARE_ACCOUNT_ID ||
  !process.env.CLOUDFLARE_API_TOKEN ||
  !!HEALTH_ID !== !!HEALTH_SECRET ||
  (!legacy &&
    (!process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ||
      !process.env.ACTIONS_ID_TOKEN_REQUEST_URL ||
      !/^[1-9]\d*$/.test(GITHUB_REPOSITORY_ID || ''))) ||
  !/^tingyi\.[a-z0-9-]+\.workers\.dev$/.test(SITE_HOST || '')
)
  throw Error('Production environment is incomplete')
const base = 'https://' + SITE_HOST
const cli = (...args) => {
  const { HEALTH_ID, HEALTH_SECRET, ACTIONS_ID_TOKEN_REQUEST_TOKEN, ACTIONS_ID_TOKEN_REQUEST_URL, ...env } =
    process.env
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
async function healthHeaders() {
  if (legacy) return { 'CF-Access-Client-Id': HEALTH_ID, 'CF-Access-Client-Secret': HEALTH_SECRET }
  const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL)
  url.searchParams.set('audience', base)
  const result = await fetch(url, {
    headers: { Authorization: 'Bearer ' + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  })
  if (!result.ok) throw Error('Health identity unavailable')
  const { value } = await result.json()
  if (!value || typeof value !== 'string') throw Error('Missing health identity')
  return { Authorization: 'Bearer ' + value }
}
async function check(identity, path, authenticated, method = 'GET') {
  const headers = authenticated ? { ...identity } : {}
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
async function eventually(version, build) {
  for (let i = 0; i < 6; i++) {
    try {
      const identity = await healthHeaders()
      await verifyRelease(check.bind(null, identity), version, build)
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
  const expected = await readBuild('dist')
  const bindings = legacy
    ? []
    : [
        '--var',
        'AUTH_MODE:github',
        '--var',
        'SITE_HOST:' + SITE_HOST,
        '--var',
        'DEPLOY_REPO_ID:' + GITHUB_REPOSITORY_ID,
      ]
  cli('deploy', '--keep-vars', '--message', GITHUB_SHA, ...bindings)
  release = deployed()
  if (!release || release === previous) throw Error('Version was not deployed')
  await eventually(release, expected)
  console.log('Production deployment verified.')
} catch {
  console.error('Release or health verification failed.')
  try {
    const restored = await restorePrevious(
      previous,
      release,
      deployed,
      (version) => cli('rollback', version, '--yes', '--message', 'Failed health check'),
      eventually,
    )
    if (restored) console.error('Previous version restored and verified.')
  } catch {
    console.error('Automatic rollback could not be confirmed. Inspect production immediately.')
  }
  process.exitCode = 1
}
