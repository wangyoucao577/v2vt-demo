import type { Vocabulary } from '../src/vocabulary.ts'
import type { Run } from './lifecycle.ts'
import type { Operation, ProviderResult } from './provider.ts'
import { joinBody } from './stt-body.ts'
import { explicitRejection, providerCode } from '../src/startup.ts'
import { redactRequest, type CaptureRequest } from '../src/request-body.ts'
import { fetchProvider } from './join-response.ts'

const states = ['IDLE', 'STARTING', 'RUNNING', 'STOPPING', 'STOPPED', 'RECOVERING', 'FAILED']
const identifier = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-zA-Z0-9_-]{6,100}$/.test(id)
type Agent = { agent_id?: string; status?: string; channel?: string; name?: string; create_ts?: number }
type Body = Agent & { data?: Agent & { list?: Agent[] }; meta?: { cursor?: string; total?: number } }

export async function sttRequest(
  op: Operation,
  r: Run,
  app: string,
  token: string,
  vocabulary?: Vocabulary,
  capture?: CaptureRequest,
): Promise<ProviderResult> {
  const base = 'https://api.agora.io/api/speech-to-text/v1/projects/' + app
  const call = async (path: string, method = 'GET', body?: unknown) => {
    const encoded = body ? JSON.stringify(body) : undefined
    if (path === '/join' && encoded && capture) await capture(redactRequest(JSON.parse(encoded)), base + path)
    const signal = AbortSignal.timeout(path === '/join' ? 10000 : 5500)
    const init = {
      method,
      redirect: 'manual' as const,
      signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'agora token="' + token + '"' },
      body: encoded,
    }
    const { response, payload } = await fetchProvider(base + path, init, path === '/join' ? r : undefined)
    const http = response.status
    const data = response.ok ? (payload as Body | null) : null
    return { http, data, reason: response.ok ? undefined : providerCode(payload, http) }
  }
  // Each run owns a fresh random channel. An incomplete or ambiguous lookup
  // must never select an agent to stop.
  async function list(state: number) {
    const query = new URLSearchParams({ channel: r.channel, state: String(state), limit: '20' })
    const { http, data, reason } = await call('/agents?' + query)
    const items = data?.data?.list
    if (
      !Array.isArray(items) ||
      data?.meta?.cursor ||
      items.length >= 20 ||
      (data?.meta?.total ?? 0) > items.length ||
      items.some(
        (x) =>
          !identifier(x?.agent_id) ||
          x.status !== states[state] ||
          (x.channel != null && x.channel !== r.channel) ||
          (x.name != null && x.name !== r.name),
      )
    )
      return { http, reason: reason ?? 'LIST_UNCONFIRMED' }
    return { http, ids: items.map((x) => x.agent_id!) }
  }
  if (op === 'probe') {
    const page = await list(2)
    return {
      http: page.http,
      reason: page.ids?.length === 0 ? 'LIST_AVAILABLE' : (page.reason ?? 'CHANNEL_BUSY'),
    }
  }
  if (op === 'find') {
    // The default list includes RUNNING only. Check every state after an uncertain join.
    const pages = await Promise.all(states.map((_, i) => list(i)))
    const failed = pages.find((p) => !p.ids)
    if (failed) return { http: failed.http, reason: failed.reason }
    const ids = new Set(pages.flatMap((p) => p.ids!))
    return ids.size === 1
      ? { http: 200, id: [...ids][0] }
      : { http: 200, reason: ids.size ? 'AMBIGUOUS' : 'NO_MATCH' }
  }

  let result
  if (op === 'join') {
    const body = joinBody({
      channel: r.channel,
      uid: r.uid,
      bot: r.agent,
      source: r.source,
      target: r.target ?? '',
    })
    result = await call('/join', 'POST', {
      ...body,
      keywords: vocabulary?.keywords,
      rtcConfig: { ...body.rtcConfig, pubBotToken: token },
    })
  } else {
    if (!identifier(r.agentId)) throw Error('Identity')
    const path = '/agents/' + r.agentId
    if (op === 'leave') {
      const { http, reason } = await call(path + '/leave', 'POST')
      return { http, reason }
    }
    result = await call(path)
    if (result.http === 404) {
      const stopped = await list(4)
      if (stopped.ids?.includes(r.agentId)) return { http: 200, id: r.agentId, state: 'STOPPED' }
    }
  }
  const { http, data, reason } = result
  if (reason)
    return {
      http,
      reason,
      rejected: op === 'join' && explicitRejection(http),
    }
  const task = data?.data ?? data
  if (!identifier(task?.agent_id) || (op === 'query' && task.agent_id !== r.agentId))
    return { http, reason: op === 'join' ? providerCode(data, http) : 'IDENTITY_UNCONFIRMED' }
  const created = Number(task.create_ts) * 1000
  return {
    http,
    id: task.agent_id,
    state: states.includes(task.status ?? '') ? task.status : undefined,
    started: created > 0 && created <= Date.now() + 30000 ? created : undefined,
  }
}
