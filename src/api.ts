import type { Vocabulary } from './vocabulary.ts'
import type { Engine } from './contract.ts'
import type { Run } from '../worker/lifecycle.ts'
export type Ticket = {
  appId: string
  channel: string
  uid: number
  agent: number
  rtc: string
  engine?: Engine
  rtm?: string
  epoch: number
}
export class Problem extends Error {
  readonly http?: number
  constructor(message: string, http?: number) {
    super(message)
    this.http = http
  }
}
export async function control<T = Run>(
  op: string,
  id: string,
  options: {
    vocabulary?: Vocabulary
    vocabularyScope?: string
    engine?: Engine
    source?: string
    target?: string
    epoch?: number
    claim?: string
  } = {},
  timeout = 18000,
): Promise<T> {
  const cancel = new AbortController()
  const deadline = setTimeout(() => cancel.abort(), timeout)
  try {
    const response = await fetch('/api/' + op, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', 'X-TingYi': '1' },
      body: JSON.stringify({ id, ...options }),
      signal: cancel.signal,
    })
    if (response.status === 401 || response.type === 'opaqueredirect')
      throw new Problem('Waiting for sign-in. Reload to continue.', 401)
    if (response.status === 413)
      throw new Problem('The request is too large. Shorten the vocabulary and try again.', 413)
    if (op === 'start' && response.status === 400)
      throw new Problem('Check the vocabulary format and try again.', 400)
    if (response.status === 403) throw new Problem('Access denied', 403)
    if (response.status === 409) throw new Problem('Another tab is using this record')
    if (response.status === 422) throw new Problem('This language pair is unavailable.', 422)
    if (!response.ok) throw new Problem('Control ' + op + ' · HTTP ' + response.status)
    return (await response.json()) as T
  } finally {
    clearTimeout(deadline)
  }
}
export function safeError(e: unknown) {
  if (e instanceof Problem) return e.message
  if (e instanceof DOMException)
    return (
      (
        {
          NotAllowedError: 'Microphone permission denied. Check site access.',
          NotFoundError: 'No matching microphone found.',
          NotReadableError: 'Device unavailable or busy.',
          OverconstrainedError: 'Selected microphone is unavailable.',
          TimeoutError: 'Timed out',
          AbortError: 'Cancelled',
        } as Record<string, string>
      )[e.name] ?? 'Browser media error'
    )
  const code = (e as { code?: unknown })?.code
  return /^[-A-Z0-9_]{1,30}$/.test(String(code)) ? 'SDK ' + code : 'Operation failed'
}
