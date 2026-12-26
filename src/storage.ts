import type { Engine, JoinResponse } from './contract.ts'
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { protectStorage, type Row } from './core.ts'
import type { Timeline } from './connections.ts'

export type Summary = Timeline & {
  id: string
  title?: string
  engine?: Engine
  source: string
  target?: string
  started: number
  ended?: number
  stop?: string
  runId?: string
  epoch?: number
  elapsed?: number
  last?: number
  interrupted?: boolean
  segment?: number
  createdRemote?: boolean
  startUnconfirmed?: boolean
  startRequest?: string
  startUrl?: string
  joinResponse?: JoinResponse
}
interface Records extends DBSchema {
  runs: { key: string; value: Summary }
  captions: { key: string; value: Row; indexes: { run: string } }
}
let handle: Promise<IDBPDatabase<Records>> | undefined
function db() {
  if (!handle) {
    handle = openDB<Records>('tingyi-checks', 1, {
      upgrade(store) {
        store.createObjectStore('runs', { keyPath: 'id' })
        store.createObjectStore('captions', { keyPath: 'id' }).createIndex('run', 'run')
      },
      blocking() {
        void handle?.then((x) => x.close())
        handle = undefined
      },
      terminated() {
        handle = undefined
      },
    }).catch((err) => {
      handle = undefined
      throw err
    })
  }
  return handle
}
export async function saveSummary(record: Summary, create = false) {
  const snapshot = structuredClone(record)
  const tx = (await db()).transaction('runs', 'readwrite')
  const before = await tx.store.get(record.id)
  // Only a new translation can create a row. A late status reply from another
  // tab must never recreate history that the user already cleared.
  if (!before && !create) {
    await tx.done
    return false
  }
  if (
    !before ||
    (before.segment ?? 0) < (snapshot.segment ?? 0) ||
    ((before.segment ?? 0) === (snapshot.segment ?? 0) && (before.epoch ?? 0) <= (snapshot.epoch ?? 0))
  ) {
    // A periodic save or a resumed task must not undo a rename in another tab.
    if (before) snapshot.title = before.title
    await tx.store.put(snapshot)
  }
  await tx.done
  return true
}
export type HistorySnapshot = { records: Summary[]; captionCount: number }
export type Removal = { kind: 'delete'; record: Summary } | { kind: 'clear'; history: HistorySnapshot }

export async function historyList() {
  const tx = (await db()).transaction(['runs', 'captions'])
  const [records, captionCount] = await Promise.all([
    tx.objectStore('runs').getAll(),
    tx.objectStore('captions').count(),
  ])
  records.sort((a, b) => b.started - a.started)
  return { records, captionCount }
}
export async function readRun(id: string) {
  const tx = (await db()).transaction(['runs', 'captions'])
  const [run, rows] = await Promise.all([
    tx.objectStore('runs').get(id),
    tx.objectStore('captions').index('run').getAll(id),
  ])
  return { run, rows }
}
export const titleLimit = 120

export async function renameRecord(record: Summary, name: string) {
  const title = name.trim()
  if (!title || title.length > titleLimit) return false
  const tx = (await db()).transaction('runs', 'readwrite')
  const current = await tx.store.get(record.id)
  if (!current || current.title !== record.title) return false
  await tx.store.put({ ...current, title })
  await tx.done
  return true
}

export function finished(record: Summary) {
  return !!record.ended && record.stop !== 'pending' && !record.startUnconfirmed
}

export async function removeRecords(selection: Removal) {
  const tx = (await db()).transaction(['runs', 'captions'], 'readwrite')
  const runs = tx.objectStore('runs')
  const captions = tx.objectStore('captions')
  try {
    if (selection.kind === 'clear') {
      // Check for concurrent changes in the same transaction that clears both
      // stores. Include abandoned runs, pending stops and orphaned captions.
      const { records, captionCount } = selection.history
      const [current, count] = await Promise.all([runs.getAll(), captions.count()])
      const byId = new Map(current.map((r) => [r.id, r]))
      if (
        count !== captionCount ||
        current.length !== records.length ||
        records.some((r) => !sameRecord(byId.get(r.id), r))
      )
        return false
      await runs.clear()
      await captions.clear()
    } else {
      const { record } = selection
      const { id } = record
      const row = await runs.get(id)
      if (!row || !finished(row) || !sameRecord(row, record)) return false
      const keys = await captions.index('run').getAllKeys(id)
      await Promise.all([runs.delete(id), ...keys.map((key) => captions.delete(key))])
    }
    await tx.done
    return true
  } catch (error) {
    // A synchronous failure can also happen after prior deletes were queued.
    try {
      tx.abort()
    } catch {
      // Already aborted by IndexedDB.
    }
    await tx.done.catch(() => {})
    throw error
  }
}

function sameRecord(row: Summary | undefined, expected: Summary) {
  return (
    !!row &&
    row.title === expected.title &&
    row.started === expected.started &&
    row.ended === expected.ended &&
    row.stop === expected.stop &&
    row.startUnconfirmed === expected.startUnconfirmed &&
    row.last === expected.last &&
    row.interrupted === expected.interrupted &&
    row.runId === expected.runId &&
    row.epoch === expected.epoch &&
    row.segment === expected.segment
  )
}
export async function ownRecord(id: string): Promise<(() => void) | null> {
  if (!navigator.locks) return () => {}
  return new Promise((done, fail) => {
    void navigator.locks
      .request('tingyi:' + id, { ifAvailable: true }, (lock) => {
        if (!lock) {
          done(null)
          return
        }
        return new Promise<void>((release) => done(release))
      })
      .catch(fail)
  })
}
export class Queue {
  private dirty = new Map<string, Row>()
  private firstError?: number
  private saving?: Promise<void>
  committed = 0
  get unsaved() {
    return this.dirty.size
  }
  get failed() {
    return this.firstError !== undefined
  }
  put(row: Row) {
    this.dirty.set(row.id, row)
    if (!this.failed) void this.flush()
  }
  overLimit() {
    if (!this.failed) return false
    const size = new Blob([JSON.stringify([...this.dirty.values()])]).size
    return protectStorage(this.firstError, size, performance.now())
  }
  async flush() {
    if (!this.saving && this.unsaved)
      this.saving = this.write().finally(() => {
        this.saving = undefined
      })
    await this.saving
  }
  private async write() {
    try {
      const store = await db()
      while (this.dirty.size) {
        const rows = [...this.dirty.values()]
        const tx = store.transaction(['runs', 'captions'], 'readwrite')
        const valid = await tx.objectStore('runs').get(rows[0].run)
        if (!valid) throw new Error('Record missing')
        await Promise.all([...rows.map((r) => tx.objectStore('captions').put(r)), tx.done])
        for (const row of rows) if (this.dirty.get(row.id) === row) this.dirty.delete(row.id)
        this.committed += rows.length
      }
      this.firstError = undefined
    } catch {
      this.firstError ??= performance.now()
    }
  }
}
