import type { Run } from '../worker/lifecycle.ts'

// Only these fixed codes may cross the provider boundary. Error messages can echo
// request text, credentials or identifiers, even for otherwise routine failures.
const reasons: Record<string, string> = {
  INVALID_ARGUMENT: 'Invalid request parameters.',
  INVALID_PARAMETER: 'Invalid request parameters.',
  UNSUPPORTED_LANGUAGE: 'Unsupported language.',
  INVALID_LANGUAGE: 'Unsupported language.',
  PERMISSION_DENIED: 'Service access denied.',
  UNAUTHENTICATED: 'Service access denied.',
  RESOURCE_EXHAUSTED: 'Service limit reached.',
  UPSTREAM_TIMEOUT: 'Timed out',
  NETWORK_FAILURE: 'Control connection lost',
  FETCH_FAILED: 'Control connection lost',
  DNS_FAILURE: 'Control connection lost',
  TLS_FAILURE: 'Control connection lost',
  NETWORK_POLICY: 'Control connection lost',
  TRANSPORT_UNKNOWN: 'No start response received.',
  IDENTITY_UNCONFIRMED: 'No verified task ID was returned.',
  NAME_MISMATCH: 'No verified task ID was returned.',
  NO_RESPONSE: 'No start response received.',
}

export function startCode(value: unknown) {
  if (typeof value !== 'string') return
  if (Object.hasOwn(reasons, value) || /^HTTP_[1-5]\d\d$/.test(value)) return value
}

export function providerCode(body: unknown, http: number) {
  const data = body as { code?: unknown; reason?: unknown; error?: { code?: unknown } } | null
  for (const value of [data?.code, data?.reason, data?.error?.code]) {
    if (typeof value === 'string' && Object.hasOwn(reasons, value)) return value
  }
  return http >= 200 && http < 300 ? 'IDENTITY_UNCONFIRMED' : 'HTTP_' + http
}

export function explicitRejection(http: number) {
  return [400, 401, 403, 404, 405, 413, 422, 429].includes(http)
}

export function startReason(code: string) {
  if (Object.hasOwn(reasons, code)) return reasons[code]
  switch (code) {
    case 'HTTP_408':
    case 'HTTP_504':
      return 'Timed out'
    case 'HTTP_400':
    case 'HTTP_422':
      return 'Invalid request parameters.'
    case 'HTTP_401':
    case 'HTTP_403':
      return 'Service access denied.'
    case 'HTTP_413':
      return 'The request is too large. Shorten the vocabulary and try again.'
    case 'HTTP_429':
      return 'Service limit reached.'
    default:
      return /^HTTP_5\d\d$/.test(code) ? 'Service temporarily unavailable.' : 'Unknown'
  }
}

export function isStartTimeout(code: unknown) {
  return code === 'UPSTREAM_TIMEOUT' || code === 'HTTP_408' || code === 'HTTP_504'
}

// Older records have no join snapshot. Only a rejection still has its original
// HTTP status. A subsequent successful list call is not evidence of a good join.
export function startupStats(r: Run) {
  const rejected = r.phase === 'rejected'
  const status = r.startHttp ?? (rejected ? r.lastHttp : undefined)
  const error =
    startCode(r.startError) ??
    (rejected ? (startCode(r.reason) ?? (status ? 'HTTP_' + status : undefined)) : undefined)
  return {
    startHttp: status || '—',
    startError: error ?? '—',
    startReason: error ? startReason(error) : '—',
  }
}

export function startFailure(r: Run, vocabulary: boolean) {
  const { startHttp, startReason } = startupStats(r)
  let hint = startReason
  if (startReason === 'Invalid request parameters.' || startReason === 'Unsupported language.') {
    hint = vocabulary
      ? 'Check language and vocabulary settings.'
      : r.source === 'auto'
        ? 'Check your settings or choose a specific source language.'
        : 'Try another language pair or engine.'
  }
  return [
    r.engine === 'stt' ? 'STT' : 'V2VT',
    'Start failed',
    typeof startHttp === 'number' && startHttp >= 400 && 'HTTP ' + startHttp,
    hint !== '—' && hint !== 'Unknown' && hint,
  ]
    .filter(Boolean)
    .join(' · ')
}
