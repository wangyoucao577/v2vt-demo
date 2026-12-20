import { execFileSync } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { resolve } from 'node:path'
import { readBuild, restorePrevious, verifyRelease } from './release-checks.ts'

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
async function eventually(version, build) {
  for (let i = 0; i < 6; i++) {
    try {
      await verifyRelease(check, version, build)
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
  cli('deploy', '--keep-vars', '--message', GITHUB_SHA)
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
