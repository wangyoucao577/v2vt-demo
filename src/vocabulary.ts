import type { Engine } from './contract.ts'

export type Vocabulary = {
  keywords?: string[]
  terms?: { source: string; target: string }[]
  context?: string
}
export type VocabularyField = keyof Vocabulary
export type VocabularyDraft = Record<VocabularyField, { enabled: boolean; text: string }>
export const emptyDraft: VocabularyDraft = {
  keywords: { enabled: false, text: '' },
  terms: { enabled: false, text: '' },
  context: { enabled: false, text: '' },
}

const lines = (raw: string) => raw.split(/\r\n?|\n/).map((line) => line.trim().normalize('NFC'))
export function parseTerms(raw: string) {
  const terms = new Map<string, string>()
  const entries = lines(raw)
  for (const [index, line] of entries.entries()) {
    if (!line) continue
    const separator = line.indexOf('=')
    const source = line.slice(0, separator).trim()
    const target = line.slice(separator + 1).trim()
    if (separator < 1 || !source || !target || (terms.has(source) && terms.get(source) !== target))
      return { errorLine: index + 1 }
    terms.set(source, target)
  }
  return { values: Array.from(terms, ([source, target]) => ({ source, target })) }
}

export function normalizeDraft(draft: VocabularyDraft, engine: Engine) {
  const keywords = [...new Set(lines(draft.keywords.text).filter(Boolean))].join('\n')
  const fields: VocabularyDraft = {
    ...draft,
    keywords: { text: keywords, enabled: !!keywords && draft.keywords.enabled },
  }
  if (engine === 'v2vt') {
    const terms = parseTerms(draft.terms.text)
    if (!terms.values) return { errorLine: terms.errorLine }
    const text = terms.values.map(({ source, target }) => source + '=' + target).join('\n')
    const context = draft.context.text.trim()
    fields.terms = { text, enabled: !!text && draft.terms.enabled }
    fields.context = { text: context, enabled: !!context && draft.context.enabled }
  }
  return { fields }
}

export function activeVocabulary(draft: VocabularyDraft, engine: Engine): Vocabulary | undefined {
  const data: Vocabulary = {}
  if (draft.keywords.enabled && draft.keywords.text) data.keywords = draft.keywords.text.split('\n')
  if (engine === 'v2vt') {
    if (draft.terms.enabled && draft.terms.text) data.terms = parseTerms(draft.terms.text).values
    if (draft.context.enabled && draft.context.text) data.context = draft.context.text
  }
  return Object.keys(data).length ? data : undefined
}

const nonempty = (v: unknown): v is string => typeof v === 'string' && !!v.trim()
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
export function validVocabulary(v: unknown, engine: Engine): v is Vocabulary {
  if (!object(v)) return false
  const allowed = engine === 'stt' ? ['keywords'] : ['keywords', 'terms', 'context']
  if (Object.keys(v).some((key) => !allowed.includes(key))) return false
  if (v.keywords !== undefined && (!Array.isArray(v.keywords) || !v.keywords.every(nonempty)))
    return false
  if (v.context !== undefined && !nonempty(v.context)) return false
  if (
    v.terms !== undefined &&
    (!Array.isArray(v.terms) ||
      !v.terms.every(
        (item) =>
          object(item) &&
          Object.keys(item).length === 2 &&
          nonempty(item.source) &&
          nonempty(item.target),
      ))
  )
    return false
  return true
}
