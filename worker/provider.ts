import type { Vocabulary } from '../src/vocabulary.ts'
import { sttRequest } from './stt.ts'
import { profile } from './profile.ts'
import type { Run } from './lifecycle.ts'
import { explicitRejection, providerCode } from '../src/startup.ts'
import { redactRequest, type CaptureRequest } from '../src/request-body.ts'
import { fetchProvider } from './join-response.ts'

export type ProviderResult = {
  http: number
  id?: string
  state?: string
  started?: number
  stopped?: number
  rejected?: boolean
  reason?: string
}
export type Operation = 'probe' | 'join' | 'find' | 'query' | 'leave'
function millis(t: unknown) {
  if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0) return
  const ms = t < 1e12 ? t * 1000 : t
  if (ms <= Date.now() + 30000) return ms
}
function identifier(x: unknown) {
  return typeof x === 'string' && /^[a-zA-Z0-9_-]{6,100}$/.test(x) ? x : undefined
}
export const available = false
export async function request(
  op: Operation,
  r: Run,
  app: string,
  token: string,
  raw?: string,
  vocabulary?: Vocabulary,
  capture?: CaptureRequest,
): Promise<ProviderResult> {
  if (r.engine === 'stt') return sttRequest(op, r, app, token, vocabulary, capture)
  const config = profile(raw)
  if (!config) return { http: 503, reason: 'PROVIDER_UNAVAILABLE' }
  const properties = { ...config.properties }
  const parameters = properties.parameters
  if (parameters && typeof parameters === 'object' && !Array.isArray(parameters)) {
    const { cascading_graph, ...remaining } = parameters as Record<string, unknown>
    if (Object.keys(remaining).length) properties.parameters = remaining
    else delete properties.parameters
  }
  const llm = properties.llm
  if (llm && typeof llm === 'object' && !Array.isArray(llm) && !Object.keys(llm).length)
    delete properties.llm
  const base = 'https://api.agora.io' + config.path + '/' + app
  if ((op === 'query' || op === 'leave') && !identifier(r.agentId)) throw Error('Identity')
  const path =
    op === 'join'
      ? '/join'
      : op === 'probe' || op === 'find'
        ? '/agents?name=' + encodeURIComponent(r.name)
        : '/agents/' + r.agentId + (op === 'leave' ? '/leave' : '')
  const body =
    op === 'join'
      ? {
          name: r.name,
          properties: {
            ...properties,
            channel: r.channel,
            token,
            agent_rtc_uid: String(r.agent),
            remote_rtc_uids: [String(r.uid)],
            enable_string_uid: false,
            idle_timeout: config.idleSeconds ?? 120,
            asr: { language: r.source, keywords: vocabulary?.keywords },
            translation: {
              language: r.target ?? 'zh-CN',
              terms: vocabulary?.terms,
              context: vocabulary?.context,
            },
            tts: { enable: false },
          },
        }
      : op === 'leave'
        ? {}
        : undefined
  const encoded = body ? JSON.stringify(body) : undefined
  if (op === 'join' && encoded && capture) await capture(redactRequest(JSON.parse(encoded)), base + path)
  const signal = AbortSignal.timeout(op === 'join' ? 10000 : 5500)
  const init = {
    method: body ? 'POST' : 'GET',
    redirect: 'manual' as const,
    headers: { 'Content-Type': 'application/json', Authorization: 'agora token="' + token + '"' },
    body: encoded,
    signal,
  }
  const { response, payload: rawPayload } = await fetchProvider(base + path, init, op === 'join' ? r : undefined)
  const http = response.status
  const payload = (rawPayload ?? {}) as Record<string, unknown>
  if (!response.ok) {
    const reason = providerCode(payload, http)
    return {
      http,
      reason,
      rejected: op === 'join' && explicitRejection(http),
    }
  }
  let item = (payload?.data ?? payload) as Record<string, unknown>
  if (op === 'probe' || op === 'find') {
    const list = Array.isArray(item) ? item : (item?.list ?? item?.agents ?? item?.items)
    if (!Array.isArray(list)) return { http, reason: 'LIST_SHAPE_UNKNOWN' }
    if (op === 'probe') return { http, reason: 'LIST_AVAILABLE' }
    const found = list.filter((v) => v?.name === r.name && (!v.channel || v.channel === r.channel))
    if (found.length !== 1) return { http, reason: found.length ? 'AMBIGUOUS' : 'NO_MATCH' }
    item = found[0]
  }
  if (item?.name && item.name !== r.name) return { http, reason: 'NAME_MISMATCH' }
  const state =
    typeof item?.status === 'string' &&
    ['STARTING', 'RUNNING', 'STOPPING', 'FAILED', 'STOPPED', 'IDLE'].includes(item.status)
      ? item.status
      : undefined
  const id = identifier(item?.agent_id)
  if (op === 'join' && !id) return { http, reason: providerCode(payload, http) }
  return {
    http,
    id,
    state,
    started: millis(item?.start_ts),
    stopped: millis(item?.stop_ts),
  }
}
