import type { Engine, JoinResponse } from '../src/contract.ts'
export type Phase =
  'prepared' | 'submitting' | 'uncertain' | 'running' | 'stopping' | 'stopped' | 'rejected' | 'cancelled'
export type Run = {
  id: string
  engine?: Engine
  name: string
  channel: string
  source: string
  target?: string
  epoch?: number
  claim?: string
  test?: boolean
  testWindow?: string
  lastChecked?: number
  uid: number
  agent: number
  agentId?: string
  phase: Phase
  created: number
  heartbeat: number
  submitted?: number
  startHttp?: number
  startError?: string
  startRequest?: string
  startUrl?: string
  joinResponse?: JoinResponse
  started?: number
  requested?: number
  stopped?: number
  confirmed?: number
  lastHttp?: number
  lastState?: string
  proof?: string
  stopAttempts?: number
  reason?: string
  lastLeave?: number
  leaveHttp?: number
}
export const terminal = (r: Run) => ['stopped', 'rejected', 'cancelled'].includes(r.phase)

// Empty lists do not prove a stop. Keep looking for a late start without
// polling every task state at high frequency forever.
export function recoveryDelay(r: Run, now: number) {
  const age = now - (r.requested ?? now)
  if (!r.agentId && r.reason === 'NO_MATCH') {
    if (age >= 3600000) return 3600000
    if (age >= 900000) return 300000
    if (age >= 60000) return 60000
  }
  return age > 30000 ? 15000 : 2500
}
export const MAX_RUN_MS = 600_000
export function testCeiling(window?: string) {
  if (window === 'english-10') return 660_000
  if (window === 'continuous-60') return 3660_000
  return MAX_RUN_MS
}
export const LEASE_MS = 60_000
export function nextDeadline(r: Run) {
  return Math.min(
    r.test === false ? Infinity : (r.submitted ?? r.created) + testCeiling(r.testWindow) - 35_000,
    r.heartbeat + LEASE_MS,
  )
}
export function canSubmit(r: Run, now: number) {
  return r.phase === 'prepared' && !r.requested && now - r.created < 600_000
}
export function stopIntent(r: Run, now: number) {
  if (terminal(r)) return
  r.requested ??= now
  if (r.phase === 'prepared') {
    r.phase = 'cancelled'
    r.proof = 'No startup submitted'
  } else r.phase = 'stopping'
}
export function confirm(
  r: Run,
  observation: { id?: string; state?: string; stopped?: number },
  now: number,
) {
  if (
    !r.agentId ||
    r.agentId !== observation.id ||
    (observation.state !== 'STOPPED' && (r.engine === 'stt' || observation.state !== 'FAILED'))
  )
    return false
  r.phase = 'stopped'
  r.confirmed = now
  r.stopped = observation.stopped
  r.proof = 'Status query: ' + observation.state
  return true
}
export function minutesOnDay(runs: Run[], now: number) {
  const offset = 8 * 3600_000,
    day = 86400_000
  const start = Math.floor((now + offset) / day) * day - offset
  const seen = new Set<string>()
  let ms = 0,
    unknown = 0
  for (const r of runs) {
    if (!r.submitted || r.phase === 'rejected') continue
    const id = r.agentId || r.id
    if (seen.has(id)) continue
    seen.add(id)
    const a = Math.max(start, r.started ?? r.submitted)
    const b = Math.min(now, r.stopped ?? r.confirmed ?? now)
    if (b > a) {
      ms += b - a
      if (!r.started || !r.stopped) unknown++
    }
  }
  return { minutes: ms / 60000, unknown }
}
