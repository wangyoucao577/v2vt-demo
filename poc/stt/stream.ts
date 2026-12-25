import { merge, type Row } from '../../src/core.ts'
import { decodeStt, type Scope } from '../../src/stt.ts'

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
        const event = await decodeStt(bytes, this.scope, received)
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
