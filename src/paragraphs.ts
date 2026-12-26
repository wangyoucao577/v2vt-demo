import type { Row, Side } from './core.ts'

export function rowTime(row: Row) {
  return row.firstAt ?? row.original?.received ?? row.translation?.received
}

// Prefer the pause between spoken fragments. Receipt times are the fallback for
// captions without media offsets. Never delay rendering to wait for another row.
function closeTogether(a: Row, b: Row) {
  const prev = a.original
  const next = b.original
  if (prev?.start != null && prev.duration != null && next?.start != null) {
    const pause = next.start - prev.start - prev.duration
    return next.start >= prev.start && pause >= -200 && pause <= 900
  }
  const left = rowTime(a)
  const right = rowTime(b)
  return left != null && right != null && right >= left && right - left <= 2200
}

const cjk = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/u
const questionOrExclamation = /[?!？！؟]/u
const continuation = /[,，、:：;；]$/u
const statement = /[.。]$/u

function fits(rows: Row[], side: Side) {
  let length = 0
  let language
  for (const row of rows) {
    const part = row[side]
    if (!part) continue
    if (language && part.language && language !== part.language) return false
    language = part.language ?? language
    const text = part.text.trim()
    if (text.length > 48 || questionOrExclamation.test(text) || /[\r\n]/.test(text)) return false
    length += cjk.test(text) ? 2 * text.length : text.length
    if (length > 72) return false
  }
  return true
}

export function canAppend(group: Row[], next: Row, links?: ReadonlyMap<string, string | null>) {
  const prev = group.at(-1)
  if (!prev || group.length >= 3 || prev.run !== next.run || prev.segment !== next.segment) return false
  // A committed join is valid only while the same two turns are adjacent.
  // null marks a paragraph start. Revisions to either side cannot change it.
  const predecessor = links?.get(next.id)
  if (predecessor !== undefined) return predecessor === prev.id
  if (prev.conflict || next.conflict || !prev.original?.final || !prev.translation?.final) return false
  // A late final should not pull a newer, already displayed paragraph back up.
  const at = rowTime(next)
  if (at == null || Math.max(prev.original.received, prev.translation.received) > at) return false
  if (prev.key.includes('unpaired-') || next.key.includes('unpaired-') || !closeTogether(prev, next))
    return false
  // Both engines encode the input identity followed by the turn in a JSON key.
  // Do not combine separate streams, even when their timestamps overlap.
  if (prev.key.slice(0, prev.key.lastIndexOf(',')) !== next.key.slice(0, next.key.lastIndexOf(',')))
    return false
  const text = prev.original.text.trim()
  // A comma signals a continuation. After a full stop, a partial turn could
  // still become a question, so give it its own line without waiting for it.
  if (!continuation.test(text)) {
    if (!statement.test(text) || text.length > 24) return false
    if (!next.original?.final || !next.translation?.final || continuation.test(next.original.text.trim()))
      return false
  }
  const rows = [...group, next]
  return fits(rows, 'original') && fits(rows, 'translation')
}

export function separator(previous: string, next: string, language?: string) {
  if (/\s$/.test(previous) || /^\s|^[,.?!，。！？、]/.test(next)) return ''
  if (language && /^(zh|ja)(-|$)/i.test(language)) return ''
  return cjk.test(previous) && cjk.test(next) ? '' : ' '
}
