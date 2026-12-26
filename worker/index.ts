import agora from 'agora-token'
import { available, request, type Operation, type ProviderResult } from './provider.ts'
import { canSubmit, confirm, nextDeadline, recoveryDelay, stopIntent, terminal, type Run } from './lifecycle.ts'
import { isStartTimeout, startCode } from '../src/startup.ts'

import { identify, type AccessSettings } from './access.ts'
import { githubAccess, type GitHubSettings } from './github.ts'
import { profile } from './profile.ts'
import { validVocabulary, type Vocabulary } from '../src/vocabulary.ts'
import { validDirection } from '../src/languages.ts'
import { startBodyBytes, supportedPairs, sttPairs, type Engine } from '../src/contract.ts'

const { RtcRole, RtcTokenBuilder, RtmTokenBuilder, ConvoAITokenBuilder } = agora

interface Env extends AccessSettings, GitHubSettings {
  AUTH_MODE?: string
  RUNS: DurableObjectNamespace
  ASSETS?: Fetcher
  LOCAL_GUARD?: string
  AGORA_APP_ID: string
  AGORA_APP_CERTIFICATE: string
  SERVICE_PROFILE?: string
  TEST_WINDOW?: string
  ENABLE_AGENT: string
  VERSION?: { id: string }
}
const valid = (e: Env) =>
  [e.AGORA_APP_ID, e.AGORA_APP_CERTIFICATE].every((x) => /^[a-f0-9]{32}$/i.test(x))
const reply = (v: unknown, status = 200) =>
  Response.json(v, { status, headers: { 'Cache-Control': 'no-store' } })
const hasService = (env: Env) => available || !!profile(env.SERVICE_PROFILE)
const isLive = (env: Env) => valid(env) && hasService(env) && env.ENABLE_AGENT === 'yes'
const commands = [
  'prepare',
  'start',
  'stop',
  'status',
  'heartbeat',
  'probe',
  'reconcile',
  'audit',
  'renew',
  'resume',
]
const validId = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
const pairs = (env: Env) => supportedPairs(profile(env.SERVICE_PROFILE)?.pairs)

// Separate local dictionaries by the signed account, including after a username change.
async function vocabularyScope(subject: string) {
  const input = new TextEncoder().encode('tingyi-vocabulary|' + subject)
  const digest = await crypto.subtle.digest('SHA-256', input)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function readBody(req: Request, limit: number) {
  if (Number(req.headers.get('Content-Length')) > limit) return
  const reader = req.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let body = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return body + decoder.decode()
    limit -= value.byteLength
    if (limit < 0) {
      await reader.cancel()
      return
    }
    body += decoder.decode(value, { stream: true })
  }
}

export default {
  async fetch(req: Request, env: Env) {
    const url = new URL(req.url)
    const local =
      !env.ASSETS &&
      url.hostname === '127.0.0.1' &&
      !!env.LOCAL_GUARD &&
      req.headers.get('X-Local-Guard') === env.LOCAL_GUARD
    const github = env.AUTH_MODE === 'github'
    const actor = local
      ? { role: 'test', subject: '' }
      : github
        ? await githubAccess(req, env)
        : !env.AUTH_MODE || env.AUTH_MODE === 'access'
          ? await identify(req, env)
          : undefined
    if (actor instanceof Response) return actor
    if (!actor) return reply({}, 403)
    if (url.pathname === '/api/health' && req.method === 'GET')
      return reply({ ok: valid(env) && hasService(env) && isLive(env), version: env.VERSION?.id })
    if (!url.pathname.startsWith('/api/')) {
      if (!env.ASSETS || !['HEAD', 'GET'].includes(req.method)) return reply({}, 404)
      const clean = new Request(req)
      for (const key of ['Cookie', 'Authorization', 'Cf-Access-Jwt-Assertion', 'CF-Access-Client-Secret'])
        clean.headers.delete(key)
      const asset = await env.ASSETS.fetch(clean)
      const headers = new Headers(asset.headers)
      const cacheable = url.pathname.startsWith('/assets/')
      const assetCache = github ? 'private, no-cache' : 'private, max-age=604800, immutable'
      headers.set('Cache-Control', cacheable ? assetCache : 'private, no-store')
      headers.set('X-Content-Type-Options', 'nosniff')
      headers.set('Referrer-Policy', 'no-referrer')
      headers.set('Permissions-Policy', 'camera=(), microphone=(self), screen-wake-lock=(self)')
      headers.set(
        'Content-Security-Policy',
        "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'self' blob:; media-src 'self' blob:; connect-src 'self' https: wss:",
      )
      return new Response(asset.body, { status: asset.status, headers })
    }
    if (actor.role === 'health') return reply({}, 403)
    const op = url.pathname.slice(5)
    if (
      req.method !== 'POST' ||
      (!local &&
        (req.headers.get('Origin') !== url.origin ||
          req.headers.get('X-TingYi') !== '1' ||
          !req.headers.get('Content-Type')?.startsWith('application/json')))
    )
      return reply({}, 403)
    if (op === 'config') {
      const user = actor.role === 'owner' || actor.role === 'member'
      const diagnostics = user && url.searchParams.get('diagnostics') === '1'
      return reply({
        vocabularyScope: user ? await vocabularyScope(actor.subject) : undefined,
        appId: diagnostics && valid(env) ? env.AGORA_APP_ID : undefined,
        configured: valid(env),
        enabled: isLive(env),
        provider: hasService(env),
        pairs: pairs(env),
        sttPairs: valid(env) && hasService(env) ? sttPairs : undefined,
        local,
        github: github && user,
      })
    }
    if (!commands.includes(op) || (!local && ['audit', 'reconcile'].includes(op))) return reply({}, 404)
    const body = await readBody(req,op === 'start' ? startBodyBytes : 2048)
    if (body === undefined) return reply({}, 413)
    let data
    try {
      data = JSON.parse(body)
    } catch {
      return reply({}, 400)
    }
    if (!validId(data?.id)) return reply({}, 400)
    const { id, source, target, claim, epoch, engine, vocabulary } = data
    if (vocabulary !== undefined) {
      if (op !== 'start' || !engine || !validVocabulary(vocabulary,engine)) return reply({},400)
      const scope = local ? 'local' : await vocabularyScope(actor.subject)
      if ((!local && actor.role === 'test') || data.vocabularyScope !== scope) return reply({},403)
    }
    if (engine !== undefined && engine !== 'v2vt' && engine !== 'stt') return reply({}, 400)
    if (claim !== undefined && !validId(claim)) return reply({}, 400)
    if (
      !local &&
      ['start', 'heartbeat', 'renew', 'resume', 'stop'].includes(op) &&
      !Number.isSafeInteger(epoch)
    )
      return reply({}, 400)
    const stub = env.RUNS.get(env.RUNS.idFromName(actor.subject ? actor.subject + ':' + id : id))
    return stub.fetch('https://task.internal/api/' + op, {
      method: 'POST',
      body: JSON.stringify({ id, source, target, claim, epoch, engine, vocabulary, test: actor.role === 'test' }),
    })
  },
}

export class Session {
  private state: DurableObjectState
  private env: Env
  constructor(state: DurableObjectState, env: Env) {
    this.state = state
    this.env = env
  }
  private get store() {
    return this.state.storage
  }
  private async call(op: Operation, r: Run, vocabulary?: Vocabulary): Promise<ProviderResult> {
    const { AGORA_APP_ID: app, AGORA_APP_CERTIFICATE: cert } = this.env
    try {
      const ttl = r.test === false ? 86400 : r.testWindow === 'continuous-60' ? 3900 : 900
      const token = r.engine === 'stt'
        ? RtcTokenBuilder.buildTokenWithUid(app, cert, r.channel, r.agent, RtcRole.PUBLISHER, ttl, ttl)
        : ConvoAITokenBuilder.buildToken(app, cert, r.channel, String(r.agent), ttl, ttl)
      return await request(op, r, app, token, this.env.SERVICE_PROFILE, vocabulary, async (body, url) => {
        r.startRequest = body
        r.startUrl = url
        await this.save(r)
      })
    } catch (error) {
      const e = error as { name?: string; message?: string }
      const message = e.message || ''
      const reason =
        e.name === 'TimeoutError' || e.name === 'AbortError'
          ? 'UPSTREAM_TIMEOUT'
          : /illegal invocation/i.test(message)
            ? 'BAD_RECEIVER'
            : /private|disallow|address is not allowed/i.test(message)
              ? 'NETWORK_POLICY'
              : /Cannot read properties/.test(message)
                ? 'UNDEFINED_FIELD'
                : /not a function/.test(message)
                  ? 'MISSING_FUNCTION'
                  : /not a constructor/.test(message)
                    ? 'MISSING_CLASS'
                    : /signal|AbortSignal/i.test(message)
                      ? 'SIGNAL_FAILURE'
                      : /fetch failed/i.test(message)
                        ? 'FETCH_FAILED'
                        : /header/i.test(message)
                          ? 'HEADER_ERROR'
                          : /Invalid URL/.test(message)
                            ? 'URL_ERROR'
                            : /certifi|TLS/i.test(e.message || '')
                              ? 'TLS_FAILURE'
                              : /dns|resolve/i.test(e.message || '')
                                ? 'DNS_FAILURE'
                                : /connect|network/i.test(e.message || '')
                                  ? 'NETWORK_FAILURE'
                                  : e.name === 'TypeError'
                                    ? 'UPSTREAM_TYPE_ERROR'
                                    : 'TRANSPORT_UNKNOWN'
      return { http: 0, reason }
    }
  }
  private async save(r: Run) {
    await this.store.put('task', r)
    if (terminal(r)) await this.store.setAlarm(Date.now() + 7 * 86400000)
    else {
      const now = Date.now()
      const when =
        r.requested || r.phase === 'uncertain' || r.phase === 'submitting'
          ? now + recoveryDelay(r, now)
          : r.phase === 'prepared'
            ? r.created + 600000
            : nextDeadline(r)
      await this.store.setAlarm(Math.max(when, now + 500))
    }
  }
  async alarm() {
    await this.state.blockConcurrencyWhile(async () => {
      const r = await this.store.get<Run>('task')
      if (!r) return
      if (terminal(r)) {
        await this.store.deleteAll()
        return
      }
      if (
        r.phase === 'prepared' ||
        Date.now() >= nextDeadline(r) ||
        r.phase === 'submitting' ||
        r.phase === 'uncertain'
      )
        stopIntent(r, Date.now())
      if (r.requested) await this.reconcile(r)
      await this.save(r)
    })
  }
  private async reconcile(r: Run) {
    if (terminal(r) || !r.submitted) return
    if (!r.agentId) {
      const found = await this.call('find', r)
      r.lastHttp = found.http
      if (!found.id) {
        r.reason = found.reason || 'IDENTITY_UNCONFIRMED'
        return
      }
      r.agentId = found.id
      await this.save(r)
    }
    if (
      r.requested &&
      (!r.lastLeave || (Date.now() - r.lastLeave >= 10000 && r.lastState !== 'STOPPING'))
    ) {
      r.stopAttempts = (r.stopAttempts ?? 0) + 1
      r.lastLeave = Date.now()
      const left = await this.call('leave', r)
      r.lastHttp = r.leaveHttp = left.http
      r.reason = left.reason
    }
    const result = await this.call('query', r)
    r.lastHttp = result.http
    if (result.id === r.agentId) {
      r.lastChecked = Date.now()
      r.lastState = result.state
      r.started ??= result.started
      if (confirm(r, result, Date.now())) r.reason = undefined
      else if (r.engine === 'stt' && result.state === 'FAILED') stopIntent(r, Date.now())
      else if (!r.requested) r.phase = 'running'
    } else r.reason = result.reason || 'STATUS_UNCONFIRMED'
  }
  async fetch(req: Request) {
    const op = new URL(req.url).pathname.slice(5)
    const {
      id,
      source,
      engine,
      vocabulary,
      target = 'zh-CN',
      epoch,
      claim,
      test,
    } = (await req.json()) as {
      id: string
      engine?: Engine
      vocabulary?: Vocabulary
      source?: string
      target?: string
      epoch?: number
      claim?: string
      test: boolean
    }
    const env = this.env
    return this.state.blockConcurrencyWhile(async () => {
      let run = await this.store.get<Run>('task')
      const now = Date.now()
      if (!run) {
        if (!['prepare', 'stop', 'probe'].includes(op)) return reply({}, 404)
        if (op === 'prepare' && (!valid(env) || !validDirection(source, target)))
          return reply({}, 422)
        const uid = (crypto.getRandomValues(new Uint32Array(1))[0] % 900000000) + 100000
        // Client request IDs are scoped to a user, provider names are project-wide.
        const channel = 'ty' + crypto.randomUUID().replaceAll('-', '')
        run = {
          id,
          engine: engine ?? 'v2vt',
          name: channel,
          channel,
          source: source || 'en-US',
          target,
          epoch: 1,
          test,
          testWindow: test ? env.TEST_WINDOW : undefined,
          uid,
          agent: uid + 1000000000,
          created: now,
          heartbeat: now,
          phase: 'prepared',
        }
      }
      const r = run
      r.epoch ??= 1
      // Missing engine on older records and prepare requests always means V2VT.
      r.engine ??= 'v2vt'
      if ((op === 'prepare' || engine !== undefined) && (engine ?? 'v2vt') !== r.engine)
        return reply({}, 409)
      if (
        !['status', 'audit', 'reconcile'].includes(op) &&
        epoch !== undefined &&
        epoch !== r.epoch &&
        !(op === 'resume' && claim && claim === r.claim)
      )
        return reply({}, 409)
      if (op === 'prepare' || op === 'renew' || op === 'resume') {
        if (!valid(env)) return reply({}, 503)
        if (op === 'prepare' && (!canSubmit(r, now) || source !== r.source || target !== r.target))
          return reply({}, 409)
        if (op !== 'prepare') {
          if (r.phase !== 'running' || r.requested || now >= nextDeadline(r)) return reply({}, 409)
          if (op === 'resume') {
            if (!claim || epoch === undefined) return reply({}, 409)
            await this.reconcile(r)
            if (
              r.phase !== 'running' ||
              !r.lastChecked ||
              r.lastChecked < now ||
              !['RUNNING', 'STARTING'].includes(r.lastState || '')
            ) {
              await this.save(r)
              return reply({}, 409)
            }
            if (claim !== r.claim) {
              r.claim = claim
              r.epoch++
            }
            r.heartbeat = Date.now()
          }
        }
        await this.save(r)
        const { AGORA_APP_ID: appId, AGORA_APP_CERTIFICATE: cert } = env
        const rtc = RtcTokenBuilder.buildTokenWithUid(
          appId,
          cert,
          r.channel,
          r.uid,
          RtcRole.PUBLISHER,
          900,
          900,
        )
        if (r.engine === 'stt')
          return reply({ rtc, engine: r.engine, epoch: r.epoch, appId, channel: r.channel, uid: r.uid, agent: r.agent })
        const rtm = RtmTokenBuilder.buildToken(appId, cert, String(r.uid), 900)
        return reply({ rtc, rtm, epoch: r.epoch, appId, channel: r.channel, uid: r.uid, agent: r.agent })
      }
      if (op === 'probe') {
        if (!valid(env) || !hasService(env) || r.phase !== 'prepared') return reply({}, 409)
        const p = await this.call('probe', r)
        return reply({ http: p.http, reason: p.reason })
      }
      if (op === 'audit') {
        if (!valid(env) || !hasService(env) || !r.agentId || r.phase !== 'stopped') return reply({}, 409)
        const p = await this.call('query', r)
        if (p.id === r.agentId && p.state === r.lastState) {
          r.started ??= p.started
          r.stopped ??= p.stopped
          await this.save(r)
          return reply({ ...r, checkedNow: true })
        }
        return reply({ ...r, checkedNow: false })
      }
      if (op === 'status' || terminal(r)) return reply(r)
      if (op === 'start' && r.phase === 'prepared' && !canSubmit(r, now)) return reply({}, 409)
      if (op === 'start' && canSubmit(r, now)) {
        if (!isLive(env)) return reply({}, 403)
        r.phase = 'submitting'
        r.submitted = r.heartbeat = now
        await this.save(r)
        // Only the credential-redacted request snapshot is retained for diagnostics.
        const result = await this.call('join', r, vocabulary)
        // Reconciliation changes lastHttp and reason. Keep the original join outcome separate.
        r.startHttp = result.http
        if (!result.id) {
          r.startError = startCode(result.reason) ?? (result.http ? 'IDENTITY_UNCONFIRMED' : 'NO_RESPONSE')
        }
        r.lastHttp = result.http
        r.lastChecked = Date.now()
        r.lastState = result.state
        r.reason = result.reason
        if (result.id) {
          r.agentId = result.id
          r.started = result.started
          r.phase = 'running'
        } else if (result.rejected) {
          r.phase = 'rejected'
          r.proof = 'Explicit rejection'
        } else {
          r.phase = 'uncertain'
          r.requested = Date.now()
          if (isStartTimeout(r.startError)) {
            // Return the Join timeout before find/leave/query. The persisted
            // alarm and the client's stop command handle the original task.
            await this.save(r)
            await this.store.setAlarm(Date.now() + 500)
            return reply(r)
          }
        }
      }
      if (op === 'heartbeat' && r.phase === 'running' && !r.requested) {
        if (now >= nextDeadline(r)) stopIntent(r, now)
        else {
          r.heartbeat = now
          if (now - (r.lastChecked ?? r.submitted ?? now) > 60000) await this.reconcile(r)
        }
      }
      if (op === 'stop' || (r.submitted && now >= nextDeadline(r))) stopIntent(r, now)
      if (op === 'reconcile' || op === 'stop' || r.requested) {
        await this.save(r)
        await this.reconcile(r)
      }
      await this.save(r)
      return reply(r)
    })
  }
}
