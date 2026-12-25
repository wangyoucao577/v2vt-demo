import { startBodyBytes } from '../src/contract.ts'
import { localWorker } from './runtime.mjs'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { parseEnv, parseArgs } from 'node:util'
import { readFile, lstat, mkdir, readdir, writeFile, rename } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { minutesOnDay, nextDeadline, testCeiling } from '../worker/lifecycle.ts'

const { values: o } = parseArgs({
  options: {
    port: { type: 'string', default: '4173' },
    state: { type: 'string' },
    credentials: { type: 'string' },
    adapter: { type: 'string' },
    profile: { type: 'string' },
    live: { type: 'boolean' },
    probe: { type: 'boolean' },
    audit: { type: 'boolean' },
    scenario: { type: 'string', default: 'ordinary' },
  },
})
const port = Number(o.port)
const origin = 'http://127.0.0.1:' + port
const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'microphone=(self), camera=()',
  'X-Frame-Options': 'DENY',
}
const state = o.state && resolve(o.state)
const session = randomUUID()
if (o.live && (!state || !o.credentials))
  throw Error('Live mode requires isolated state, bindings and adapter')
if (state) {
  await mkdir(state, { mode: 0o700, recursive: true })
  const st = await lstat(state)
  if (!st.isDirectory() || st.mode & 0o077 || state.startsWith(resolve('.') + '/'))
    throw Error('Use private state outside the repository')
  if (o.live) await writeFile(resolve(state, 'local-session'), session, { mode: 0o600 })
}
if (!['ordinary', 'english-10', 'continuous-60'].includes(o.scenario)) throw Error('Unknown scenario')
const env = { TEST_WINDOW: o.scenario }
if (o.credentials) {
  const st = await lstat(o.credentials)
  if (!st.isFile() || st.mode & 0o077 || st.uid !== process.getuid() || st.size > 16384)
    throw Error('Expected a private credentials file')
  const vars = parseEnv(await readFile(o.credentials, 'utf8'))
  for (const k of ['AGORA_APP_ID', 'AGORA_APP_CERTIFICATE', 'SERVICE_PROFILE'])
    env[k] = vars[k]?.trim() || ''
}
if (o.profile) {
  const st = await lstat(o.profile)
  if (!st.isFile() || st.mode & 0o077 || st.uid !== process.getuid() || st.size > 8192)
    throw Error('Expected a private service profile')
  env.SERVICE_PROFILE = await readFile(o.profile, 'utf8')
}
const { act, mf } = await localWorker(o, env, state, origin)
if (o.probe) {
  try {
    const config = (await act('config', {})).body
    console.log(config)
    if (config.configured) {
      const id = randomUUID().replaceAll('-', '')
      const ticket = await act('prepare', { id, source: 'en-US' })
      console.log({
        prepare: ticket.status,
        rtc007: ticket.body.rtc?.startsWith('007'),
        rtm007: ticket.body.rtm?.startsWith('007'),
      })
      if (config.provider) console.log('Read-only check', await act('probe', { id }))
      await act('stop', { id })
    }
  } finally {
    await mf.dispose()
  }
  process.exit(0)
}

const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
}
const isAsset = (path) =>
  path === '/' || path === '/index.html' || /^\/assets\/[A-Za-z0-9_.-]+\.(?:css|js|svg|wasm)$/.test(path)
const active = new Set()
const usage = new Map()
let lastAlert = ''
function checkUsage(planned = 0) {
  const now = Date.now()
  const { minutes } = minutesOnDay([...usage.values()], now)
  const day = new Date(now + 28800000).toISOString().slice(0, 10)
  const alert = minutes > 180 ? 'exceeded' : minutes + planned > 180 ? 'projected' : ''
  if (alert && lastAlert !== day + alert) {
    lastAlert = day + alert
    console.warn('Beijing day', day, 'V2VT minutes', minutes.toFixed(2), '180 minute reminder', alert)
  }
}
const pending = new Set()
const isTerminal = (r) => ['cancelled', 'stopped', 'rejected'].includes(r.phase)
const journal = async (id, record) => {
  if (!state || !record?.id || record.id !== id) return
  usage.set(id, record)
  const tmp = resolve(state, randomUUID() + '.tmp')
  await writeFile(tmp, JSON.stringify(record), { mode: 0o600 })
  await rename(tmp, resolve(state, id + '.json'))
  if (isTerminal(record)) active.delete(id)
}
const check = async (id, op = 'status') => {
  const result = await act(op, { id })
  if (result.status === 200) await journal(id, result.body)
  return result
}
if (o.audit) {
  if (!state || !o.credentials || o.live)
    throw Error('Read-only audit needs existing state and bindings without live mode')
  try {
    let matched = 0,
      unknown = 0
    for (const f of await readdir(state)) {
      if (!/^[0-9a-f]{32}\.json$/.test(f)) continue
      const record = JSON.parse(await readFile(resolve(state, f), 'utf8'))
      if (record.phase !== 'stopped' || !record.agentId) continue
      const { body } = await check(f.slice(0, 32), 'audit')
      if (body.agentId === record.agentId && body.checkedNow) matched++
      else unknown++
    }
    console.log({ matched, unknown })
  } finally {
    await mf.dispose()
  }
  process.exit(0)
}
if (state)
  for (const f of await readdir(state))
    if (/^[0-9a-f]{32}\.json$/.test(f)) {
      const id = f.slice(0, 32)
      const rec = JSON.parse(await readFile(resolve(state, f), 'utf8'))
      usage.set(id, rec)
      if (o.live && rec.phase === 'stopped' && rec.agentId && !rec.stopped) await check(id, 'audit')
      if (!isTerminal(rec)) {
        active.add(id)
        const result = await check(id, 'stop')
        if (!isTerminal(result.body)) console.warn('Previous run awaiting confirmation.')
      }
    }
const watchdog = setInterval(async () => {
  if (active.size) checkUsage()
  for (const id of active) {
    if (pending.has(id)) continue
    pending.add(id)
    try {
      const { body: r } = await check(id)
      if (!r.phase || isTerminal(r)) continue
      if (r.requested || r.phase === 'uncertain' || (r.submitted && Date.now() >= nextDeadline(r)))
        await check(id, r.requested ? 'reconcile' : 'stop')
    } catch {
      console.warn('Supervisor retry pending')
    } finally {
      pending.delete(id)
    }
  }
}, 2500)

const server = createServer(async (req, res) => {
  const end = (n, b = '', type = 'application/json') => {
    res.writeHead(n, { ...headers, 'Content-Type': type })
    res.end(b)
  }
  try {
    if (req.headers.host !== '127.0.0.1:' + port) return end(403)
    if (o.live && req.headers.cookie !== 'ty=' + session) return end(403)
    const path = req.url
    if (isAsset(path) && req.method === 'GET') {
      const file = path === '/' ? '/index.html' : path
      return end(200, await readFile('dist' + file), types[extname(file)] || 'application/octet-stream')
    }
    if (!/^\/api\/(config|prepare|start|stop|status|heartbeat|reconcile|resume|renew|probe)$/.test(path))
      return end(404)
    if (
      req.method !== 'POST' ||
      req.headers.origin !== origin ||
      req.headers['x-tingyi'] !== '1' ||
      req.headers['content-type'] !== 'application/json'
    )
      return end(403)
    const op = path.slice(5)
    let remaining = op === 'start' ? startBodyBytes : 1024
    const chunks = []
    for await (const chunk of req) {
      remaining -= chunk.length
      if (remaining < 0) return end(413)
      chunks.push(chunk)
    }
    const { id, source, target, epoch, claim, engine, vocabulary, vocabularyScope } =
      JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (op !== 'config' && !/^[0-9a-f]{32}$/.test(id)) return end(400)
    if (op === 'start') {
      checkUsage(testCeiling(o.scenario) / 60000)
      for (const other of active) {
        if (other === id) continue
        const { body: r } = await check(other)
        if (!r.phase || (!isTerminal(r) && (r.requested || r.phase === 'uncertain'))) return end(409)
      }
      const ready = await check(id)
      if (!ready.body.id) return end(409)
      if (!isTerminal(ready.body)) active.add(id)
    }
    const result = await act(op, { id, source, target, epoch, claim, engine, vocabulary, vocabularyScope })
    if (result.body?.phase) await journal(id, result.body)
    return end(result.status, JSON.stringify(result.body))
  } catch {
    end(500, '{}')
  }
})
server.listen(port, '127.0.0.1', () => console.log('TingYi local check', origin))
let exiting = false
async function shutdown() {
  if (exiting) return
  exiting = true
  server.close()
  for (const id of active) await check(id, 'stop').catch(() => {})
  for (let i = 0; active.size && i < 10; i++) await new Promise((r) => setTimeout(r, 2500))
  clearInterval(watchdog)
  if (active.size) console.warn('Unconfirmed runs:', active.size)
  await mf.dispose()
  process.exit(active.size ? 1 : 0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
