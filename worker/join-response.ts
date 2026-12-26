import { credentialField } from '../src/request-body.ts'
import type { Run } from './lifecycle.ts'

// Errors can echo credentials in a message, URL or plain-text proxy response.
function maskText(text: string) {
  return text
    .replace(/\b(Bearer|Basic)\s+[^\s,"'<>]+/gi, '$1 [REDACTED]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED]')
    .replace(
      /\b((?:[\w-]*token|[\w-]*secret|[\w-]*password|[\w-]*certificate|api[_-]?key|private[_-]?key|access[_-]?key|key|authorization|cookie)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;<>]+)/gi,
      '$1[REDACTED]',
    )
    .replace(/\b(?:006|007)[A-Za-z0-9+/=]{75,}/g, '[REDACTED]')
}

function requestId(headers: Headers, payload: unknown) {
  const ids: unknown[] = [
    'x-agora-request-id',
    'x-request-id',
    'request-id',
    'x-agora-requestid',
    'x-requestid',
  ].map((key) => headers.get(key))
  const root = payload as Record<string, unknown> | null
  for (const item of [root, root?.meta, root?.data, root?.error]) {
    if (!item || typeof item !== 'object') continue
    const fields = item as Record<string, unknown>
    ids.push(fields.request_id, fields.requestId, fields.requestID)
  }
  for (const id of ids) {
    if (typeof id !== 'string' && typeof id !== 'number') continue
    const value = String(id).trim()
    if (/^[\w.:/-]{1,256}$/.test(value) && maskText(value) === value) return value
  }
}

// Read once, using the original payload for lifecycle decisions. Only the
// redacted copy and the selected request ID are added to the submitted run.
export async function fetchProvider(url: string, init: RequestInit, join?: Run) {
  if (!join) {
    const response = await fetch(url, init)
    const payload = await response.json().catch(() => {
      if (init.signal?.aborted) throw init.signal.reason
      return null
    })
    return { response, payload }
  }
  const start = performance.now()
  let response: Response | undefined
  let text: string
  try {
    response = await fetch(url, init)
    text = await response.text()
  } catch (error) {
    join.joinResponse = {
      http: response?.status,
      elapsedMs: Math.round(performance.now() - start),
      requestId: response && requestId(response.headers, null),
    }
    throw init.signal?.aborted ? init.signal.reason : error
  }
  const elapsedMs = Math.round(performance.now() - start)
  let payload: unknown = null
  let body: string
  try {
    payload = JSON.parse(text)
    body = JSON.stringify(
      payload,
      (key, value) => {
        if (credentialField(key)) return '[REDACTED]'
        return typeof value === 'string' ? maskText(value) : value
      },
      2,
    )
  } catch {
    body = maskText(text)
  }
  join.joinResponse = {
    http: response.status,
    requestId: requestId(response.headers, payload),
    elapsedMs,
    body,
  }
  return { response, payload }
}
