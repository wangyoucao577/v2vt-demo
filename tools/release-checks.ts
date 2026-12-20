import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

type Probe = (path: string, authenticated: boolean, method?: 'GET' | 'POST') => Promise<Response>
type Build = { html: string; assets: string[]; readAsset: (path: string) => Promise<Uint8Array> }

export async function readBuild(directory: string): Promise<Build> {
  const names = await readdir(join(directory, 'assets'))
  return {
    html: await readFile(join(directory, 'index.html'), 'utf8'),
    assets: names.filter((name) => /^[\w.-]+\.(?:js|css)$/.test(name)).map((name) => '/assets/' + name),
    readAsset: (path) => readFile(join(directory, path)),
  }
}

function mediaType(response: Response) {
  return response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
}

function accessDenied(response: Response) {
  if ([401, 403].includes(response.status)) return true
  const location = response.headers.get('location')
  if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return false
  const login = new URL(location, response.url || undefined)
  return (
    login.protocol === 'https:' &&
    !login.username &&
    !login.password &&
    (/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(login.host) ||
      (response.url && login.origin === new URL(response.url).origin)) &&
    login.pathname.startsWith('/cdn-cgi/access/login/')
  )
}

export async function verifyRelease(check: Probe, version: string, expected?: Build) {
  const result = await check('/api/health', true)
  if (result.status !== 200 || mediaType(result) !== 'application/json') throw Error('Health denied')
  const data = await result.json()
  if (
    !data ||
    typeof data !== 'object' ||
    !('ok' in data) ||
    data.ok !== true ||
    !('version' in data) ||
    data.version !== version
  )
    throw Error('Unexpected version')

  const page = await check('/', true)
  if (page.status !== 200 || mediaType(page) !== 'text/html') throw Error('Document unavailable')
  const html = await page.text()
  if (!html.includes('TingYi') || (expected && html !== expected.html)) throw Error('Document mismatch')
  const entry = Array.from(html.matchAll(/(?:src|href)="(\/assets\/[\w.-]+\.(?:js|css))"/g), (m) => m[1])
  if (!entry.some((f) => f.endsWith('.js')) || !entry.some((f) => f.endsWith('.css')))
    throw Error('Missing script or stylesheet')
  // The RTC and RTM chunks are loaded on demand and do not appear in index.html.
  const files = new Set([...entry, ...(expected?.assets ?? [])])
  for (const file of files) {
    const asset = await check(file, true)
    const mime = mediaType(asset)
    const valid = file.endsWith('.css')
      ? mime === 'text/css'
      : mime === 'application/javascript' || mime === 'text/javascript'
    if (asset.status !== 200 || !valid) throw Error('Asset unavailable')
    const bytes = Buffer.from(await asset.arrayBuffer())
    if (!bytes.length || (expected && !bytes.equals(await expected.readAsset(file))))
      throw Error('Asset content mismatch')
  }

  for (const path of ['/', '/api/health', ...files, '/api/config']) {
    const response = await check(path, false, path === '/api/config' ? 'POST' : 'GET')
    if (!accessDenied(response)) throw Error('Anonymous request was not blocked')
  }
  if ((await check('/api/config', true, 'POST')).status !== 403)
    throw Error('Health client has excessive permissions')
}

export async function restorePrevious(
  previous: string | null,
  release: string | null,
  current: () => string | null,
  rollback: (version: string) => void,
  verify: (version: string) => Promise<void>,
) {
  if (!previous || !release || release === previous) return false
  if (current() !== release) throw Error('Deployment changed before rollback')
  rollback(previous)
  await verify(previous)
  if (current() !== previous) throw Error('Restored version is no longer current')
  return true
}
