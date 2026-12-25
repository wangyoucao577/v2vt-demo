import { openDB } from 'idb'
import { emptyDraft, type VocabularyDraft } from './vocabulary.ts'
import type { Engine } from './contract.ts'

// Keep private preferences out of the shared history database and provider task metadata.
function preferences() {
  return openDB('tingyi-personal', 1, {
    upgrade(db) {
      db.createObjectStore('vocabulary')
    },
  })
}
export async function loadVocabulary(scope: string): Promise<VocabularyDraft> {
  const db = await preferences()
  try {
    return (await db.get('vocabulary', scope)) ?? emptyDraft
  } finally {
    db.close()
  }
}
export async function saveVocabulary(scope: string, draft: VocabularyDraft, engine: Engine) {
  const db = await preferences()
  try {
    const tx = db.transaction('vocabulary', 'readwrite')
    // A keywords-only editor must never overwrite another tab's V2VT-only fields.
    const saved: VocabularyDraft =
      engine === 'v2vt'
        ? draft
        : {
            ...((await tx.store.get(scope)) ?? emptyDraft),
            keywords: draft.keywords,
          }
    await tx.store.put(saved, scope)
    await tx.done
    return saved
  } finally {
    db.close()
  }
}
