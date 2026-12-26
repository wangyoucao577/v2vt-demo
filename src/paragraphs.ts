import type { Row, Side } from './core.ts'

export function rowTime(row: Row) {
  return row.firstAt ?? row.original?.received ?? row.translation?.received
}

// Prefer the pause between spoken fragments. Receipt times are the fallback for
// captions without media offsets. Never delay rendering to wait for another row.
function closeTogether(a: Row, b: Row, natural: boolean) {
  const prev = a.original
  const next = b.original
  if (prev?.start != null && prev.duration != null && next?.start != null) {
    const pause = next.start - prev.start - prev.duration
    return next.start >= prev.start && pause >= -200 && pause <= 900
  }
  // Time spent speaking a long turn is not a pause. Use the last source
  // update, rather than the first draft, when media offsets are missing.
  const left = natural ? (prev?.received ?? rowTime(a)) : rowTime(a)
  const right = rowTime(b)
  return left != null && right != null && right >= left && right - left <= 2200
}

const cjk = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/u
const questionOrExclamation = /[?!？！؟]/u
const continuation = /[,，、:：;；]$/u
const statement = /[.。]$/u
const sentenceEnd = /[.。…]["'”’」』）)]*$/u

function fitsShortGroup(rows: Row[], side: Side) {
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

export type CaptionGrouping = 'paragraphs' | 'short' | 'sentences'

// Available width in em for each visible language. A hidden side uses Infinity.
export type LineWidths = Record<Side, number>

function estimatedLines(rows: Row[], widths: LineWidths) {
  let lines = 0
  for (const side of ['original', 'translation'] as const) {
    let em = 0
    for (const row of rows) {
      const text = row[side]?.text
      if (text) em += text.length * (cjk.test(text) ? 1 : 0.5)
    }
    lines = Math.max(lines, em / widths[side])
  }
  return lines
}

function naturalJoin(group: Row[], next: Row, text: string, widths: LineWidths) {
  const prev = group.at(-1)!
  for (const side of ['original', 'translation'] as const) {
    const a = prev[side]
    const b = next[side]
    if (a?.language && b?.language && a.language !== b.language) return false
    for (const part of [a, b]) {
      if (part && (questionOrExclamation.test(part.text) || /[\r\n]/.test(part.text))) return false
    }
  }
  // Honor the engine's leading space even after a period and before a capital.
  // Never change the text itself. A translation can arrive before its source.
  const startsWithSpace = /^[^\S\r\n]/u.test((next.original ?? next.translation)?.text ?? '')
  if (sentenceEnd.test(text)) {
    if (!startsWithSpace) return false
    // Prefer a sentence boundary near 4–6 lines. Revisions can still wrap.
    return estimatedLines(group, widths) < 4 && estimatedLines([...group, next], widths) <= 6
  }
  // If a long passage has no full stops, prefer a clause boundary over
  // splitting in the middle of a phrase.
  if (continuation.test(text) && estimatedLines(group, widths) >= 6) return false
  return true
}

export function canAppend(
  group: Row[],
  next: Row,
  links?: ReadonlyMap<string, string | null>,
  widths?: LineWidths,
) {
  const prev = group.at(-1)
  if (!prev || prev.run !== next.run || prev.segment !== next.segment) return false
  if (!widths && group.length >= 3) return false
  // A committed join is valid only while the same two turns are adjacent.
  // null marks a paragraph start. Revisions to either side cannot change it.
  const predecessor = links?.get(next.id)
  if (predecessor !== undefined) return predecessor === prev.id
  if (prev.conflict || next.conflict || !prev.original?.final) return false
  const at = rowTime(next)
  if (at == null || prev.original.received > at) return false
  if (
    prev.key.includes('unpaired-') ||
    next.key.includes('unpaired-') ||
    !closeTogether(prev, next, !!widths)
  )
    return false
  // Both engines encode the input identity followed by the turn in a JSON key.
  if (prev.key.slice(0, prev.key.lastIndexOf(',')) !== next.key.slice(0, next.key.lastIndexOf(',')))
    return false
  const text = prev.original.text.trim()
  if (widths) return naturalJoin(group, next, text, widths)
  // The short-phrase option retains the original limits and timing rules.
  if (!prev.translation?.final || prev.translation.received > at) return false
  if (!continuation.test(text)) {
    if (!statement.test(text) || text.length > 24) return false
    if (!next.original?.final || !next.translation?.final || continuation.test(next.original.text.trim()))
      return false
  }
  const rows = [...group, next]
  return fitsShortGroup(rows, 'original') && fitsShortGroup(rows, 'translation')
}

export function separator(previous: string, next: string, language?: string) {
  if (/\s$/.test(previous) || /^\s|^[,.?!，。！？、]/.test(next)) return ''
  if (language && /^(zh|ja)(-|$)/i.test(language)) return ''
  return cjk.test(previous) && cjk.test(next) ? '' : ' '
}
