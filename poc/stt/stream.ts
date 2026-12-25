import { merge, type Caption, type Row } from '../../src/core.ts'

type Scope = { run: string; channel: string; bot: number; uid: number; source: string; target: string }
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

// PoC hypothesis: each results array is a snapshot, with whitespace in the supplied text.
// Check these assumptions and textTs ordering against real frames before integration.
function parse(frame: unknown, scope: Scope, received: number): Caption | undefined {
  if (!object(frame) || 'transcript' in frame === 'translation' in frame) return
  const original = 'transcript' in frame
  const item = original ? frame.transcript : frame.translation
  if (!object(item) || item.uid !== scope.uid || !integer(item.sentenceId)) return
  if (original && item.language !== scope.source) return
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
    language: original ? scope.source : scope.target,
    final,
    text,
    received,
  }
}

export class SttStream {
  private scope: Scope
  private queue = Promise.resolve()
  private closed = false
  readonly rows = new Map<string, Row>()
  readonly counts = { accepted: 0, filtered: 0, invalid: 0, stale: 0, duplicate: 0, conflict: 0 }

  constructor(scope: Scope) {
    this.scope = { ...scope }
  }

  // Bind the channel at RTC listener registration. A late event from an old listener
  // cannot enter a new stream. Keep decode completion in delivery order.
  receive(channel: string, sender: number, bytes: Uint8Array) {
    const received = Date.now()
    if (this.closed || channel !== this.scope.channel || sender !== this.scope.bot) {
      this.counts.filtered++
      return this.queue
    }
    this.queue = this.queue.then(async () => {
      if (this.closed) return
      try {
        const event = parse(await unpack(bytes), this.scope, received)
        if (this.closed) return
        if (!event) {
          this.counts.filtered++
          return
        }
        const { row, action } = merge(this.scope.run, this.rows.get(event.key), event)
        this.rows.set(event.key, row)
        if (action === 'stale' || action === 'duplicate' || action === 'conflict') this.counts[action]++
        else this.counts.accepted++
      } catch {
        this.counts.invalid++
      }
    })
    return this.queue
  }
  close() {
    this.closed = true
  }
}
