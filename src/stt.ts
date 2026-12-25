import type { Caption } from './core.ts'

export type Scope = {
  run: string
  channel: string
  bot: number
  uid: number
  source: string
  target: string
}
type ObjectFields = Record<string, unknown>
const object = (x: unknown): x is ObjectFields => !!x && typeof x === 'object' && !Array.isArray(x)
const integer = (x: unknown): x is number => Number.isSafeInteger(x) && Number(x) >= 0
const limit = 65536

async function unpack(bytes: Uint8Array): Promise<unknown> {
  if (bytes.length > limit || bytes[0] !== 31 || bytes[1] !== 139) throw Error('Invalid frame')
  const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'))
  const reader = stream.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw Error('Oversized frame')
      text += decoder.decode(value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } finally {
    await reader.cancel().catch(() => {})
  }
}

// Preserve spacing while combining stable and interim parts of one sentence.
function parse(frame: unknown, scope: Scope, received: number): Caption | undefined {
  if (!object(frame)) return
  const original = 'transcript' in frame
  if (original === 'translation' in frame) return
  const item = original ? frame.transcript : frame.translation
  if (!object(item) || item.uid !== scope.uid || !integer(item.sentenceId)) return
  if (original && scope.source !== 'auto' && item.language !== scope.source) return
  const detected = typeof item.language === 'string' && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(item.language)
    ? item.language : undefined
  if (!Array.isArray(item.results) || !item.results.length || typeof item.isFinal !== 'boolean') return
  const parts: string[] = []
  let final = item.isFinal
  for (const segment of item.results) {
    if (!object(segment) || typeof segment.isFinal !== 'boolean') return
    if (original) {
      if (typeof segment.text !== 'string') return
      parts.push(segment.text)
    } else {
      if (segment.language !== scope.target) continue
      const texts = segment.texts
      if (!Array.isArray(texts) || !texts.every((x) => typeof x === 'string')) return
      parts.push(...texts)
    }
    final = final && segment.isFinal
  }
  const text = parts.join('')
  if (!text.trim()) return
  return {
    side: original ? 'original' : 'translation',
    key: JSON.stringify([scope.run, scope.uid, item.sentenceId]),
    order: integer(item.offset) ? item.offset : item.sentenceId,
    start: integer(item.offset) ? item.offset : undefined,
    duration: integer(item.duration) ? item.duration : undefined,
    revision: integer(item.textTs) ? item.textTs : undefined,
    language: original ? (scope.source === 'auto' ? detected : scope.source) : scope.target,
    final,
    text,
    received,
  }
}

export async function decodeStt(bytes: Uint8Array, scope: Scope, received: number) {
  return parse(await unpack(bytes), scope, received)
}
