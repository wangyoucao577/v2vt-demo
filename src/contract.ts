export type Engine = 'v2vt' | 'stt'
export type JoinResponse = {
  http?: number
  requestId?: string
  elapsedMs: number
  body?: string
}
// Compatibility fields for earlier clients. Current clients use the shared language catalog.
export const sttPairs = [['en-US', 'zh-CN']]
export const defaultPairs = [
  ['en-US', 'zh-CN'],
  ['auto', 'zh-CN'],
  ['en-US', 'ja-JP'],
  ['ja-JP', 'zh-CN'],
  ['zh-CN', 'en-US'],
]
// Transport budget in UTF-8 bytes, independent of provider word counts.
export const startBodyBytes = 1024 * 1024
export type Config = {
  vocabularyScope?: string
  configured: boolean
  enabled: boolean
  provider: boolean
  local?: boolean
  github?: boolean
}
export function isPair(pairs: string[][], source: string, target: string) {
  return source !== target && pairs.some((p) => p[0] === source && p[1] === target)
}
export function supportedPairs(value: unknown) {
  if (!Array.isArray(value)) return defaultPairs
  const code = /^[a-z]{2,3}(-[A-Za-z]{2,8})?$/
  const pairs = value.filter(
    (p): p is string[] =>
      Array.isArray(p) &&
      p.length === 2 &&
      typeof p[0] === 'string' &&
      (p[0] === 'auto' || code.test(p[0])) &&
      typeof p[1] === 'string' &&
      code.test(p[1]) &&
      p[0] !== p[1],
  )
  return pairs.length ? pairs : defaultPairs
}
