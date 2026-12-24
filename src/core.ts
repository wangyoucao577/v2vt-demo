export type InputFacts = {
  frames: number
  level: number
  nonzero: number
  rate: number
  peak: number
  muted: boolean
  ended: boolean
  context: string
  device: string
  lastFrame: number
}
export const emptyInput = (): InputFacts => ({
  frames: 0,
  level: 0,
  nonzero: 0,
  rate: 0,
  peak: 0,
  muted: false,
  ended: false,
  context: 'closed',
  device: '',
  lastFrame: 0,
})

export function measure(data: Float32Array) {
  let energy = 0,
    peak = 0,
    nonzero = 0
  for (const x of data) {
    if (!Number.isFinite(x)) continue
    energy += x * x
    peak = Math.max(peak, Math.abs(x))
    if (x !== 0) nonzero++
  }
  return { level: Math.sqrt(energy / Math.max(1, data.length)), peak, nonzero }
}

export function inputStatus(f: InputFacts, now: number) {
  if (f.ended) return 'Track ended'
  if (f.muted) return 'Input muted'
  if (f.context !== 'running') return 'Audio context ' + f.context
  if (now - f.lastFrame > 2200) return 'No new samples'
  if (!f.frames) return 'Checking samples'
  if (!f.nonzero) return 'Zero samples'
  if (f.level < 0.001) return 'Quiet input'
  return 'Sound detected'
}

export type Side = 'original' | 'translation'
export type Caption = {
  side: Side
  key: string
  order: number
  text: string
  final: boolean
  revision?: number
  language?: string
  start?: number
  duration?: number
  received: number
}
export type Row = {
  id: string
  run: string
  key: string
  order: number
  conflict?: boolean
  segment?: number
  firstAt?: number
  original?: Caption
  translation?: Caption
}
export function merge(run: string, before: Row | undefined, event: Caption) {
  if (before && (before.run !== run || event.key !== before.key))
    throw new Error('Caption scope mismatch')
  const row: Row = before || {
    id: JSON.stringify([run, event.key]),
    run,
    key: event.key,
    order: event.order,
  }
  const old = row[event.side]
  if (old) {
    if (old.final && !event.final) return { row, action: 'stale' }
    const comparable = old.revision !== undefined && event.revision !== undefined
    if (comparable && event.revision! < old.revision!) return { row, action: 'stale' }
    const same = event.text === old.text && event.final === old.final && event.language === old.language
    if (same && (!comparable || old.revision === event.revision)) return { row, action: 'duplicate' }
    if (old.final && (!comparable || event.revision === old.revision)) {
      return { row: { ...row, conflict: true }, action: 'conflict' }
    }
  }
  const order = event.side === 'original' ? event.order : (row.original?.order ?? event.order)
  return { row: { ...row, order, [event.side]: event }, action: old ? 'revision' : 'insert' }
}

export function captionFrom(value: unknown): Caption | undefined {
  if (!value || typeof value !== 'object') return
  const v = value as Record<string, unknown>
  const side =
    v.object === 'user.transcription'
      ? 'original'
      : v.object === 'user.translation'
        ? 'translation'
        : undefined
  if (!side || typeof v.text !== 'string' || !v.text.trim() || v.text.length > 65536) return
  const turn = v.turn_id,
    stream = v.stream_id,
    user = v.user_id
  const identifiable = (x: unknown) =>
    (typeof x === 'string' && x.length > 0 && x.length <= 128) || Number.isSafeInteger(x)
  const key =
    identifiable(turn) && (identifiable(user) || identifiable(stream))
      ? JSON.stringify([String(user ?? ''), String(stream ?? ''), String(turn)])
      : 'unpaired-' + crypto.randomUUID()
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : undefined)
  return {
    side,
    key,
    order:
      num(turn) ??
      (typeof turn === 'string' && /^\d+$/.test(turn) ? Number(turn) : undefined) ??
      num(v.start_ms) ??
      Date.now(),
    text: v.text,
    final: v.final === true,
    revision: num(v.revision),
    start: num(v.start_ms),
    duration: num(v.duration_ms),
    language: typeof v.language === 'string' ? v.language : undefined,
    received: Date.now(),
  }
}

export type Evidence = {
  loudSince: number
  received: number
  sent: number
  original: number
  translation: number
}
export const missingTranslation = 'Original received but no translation'
export const missingCaptions = 'Audio is uploading but no captions are arriving'
export const stalledUpload = 'Sound detected but upload stalled'
export function warning(now: number, e: Evidence) {
  if (!e.loudSince) return ''
  if (now - Math.max(e.loudSince, e.sent) >= 4000) return stalledUpload
  if (now - Math.max(e.loudSince, e.received) >= 8000) return missingCaptions
  if (e.original > e.translation && now - Math.max(e.loudSince, e.translation) >= 8000)
    return missingTranslation
  return ''
}
export const limit = { bytes: 2 * 1024 * 1024, ms: 10 * 60 * 1000 }
export function protectStorage(firstError: number | undefined, bytes: number, now: number) {
  return firstError !== undefined && (now - firstError >= limit.ms || bytes >= limit.bytes)
}
