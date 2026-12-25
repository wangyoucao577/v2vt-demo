import { isSource } from './languages.ts'

const hidden = '[REDACTED]'
const privateField =
  /token|certificate|credential|secret|password|authorization|api.?key|^key$|app.?id|^name$|channel|^(?!enable_).*uids?$|keywords|terms|context|prompt|messages/i
const languages = new Set([
  'properties.asr.language',
  'properties.translation.language',
  'languages.*',
  'translateConfig.languages.*.source',
  'translateConfig.languages.*.target.*',
])

// Default-deny strings. Unknown provider options can contain URLs, personal text
// or credentials under arbitrary keys. Keep structure and ordinary scalar settings.
export function redactRequest(body: unknown): string {
  let nodes = 0
  function visit(value: unknown, path: string, depth: number): unknown {
    if (++nodes > 4096 || depth > 24) return hidden
    if (Array.isArray(value))
      return value.length > 1024 ? hidden : value.map((v) => visit(v, path + '.*', depth + 1))
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([key, child]) => {
          const safeKey = /^[a-zA-Z_][a-zA-Z_0-9]{0,63}$/.test(key) ? key : '[REDACTED KEY]'
          return [
            safeKey,
            privateField.test(key) ? hidden : visit(child, path ? path + '.' + key : key, depth + 1),
          ]
        }),
      )
    }
    if (typeof value === 'boolean' || value === null) return value
    if (typeof value === 'number') return Number.isFinite(value) ? value : hidden
    if (typeof value === 'string') return languages.has(path) && isSource(value) ? value : hidden
    return hidden
  }
  return JSON.stringify(visit(body, '', 0), null, 2)
}

export type CaptureRequest = (body: string) => Promise<void>
