export interface ServiceProfile {
  path: string
  properties: Record<string, unknown>
  pairs?: string[][]
  idleSeconds?: number
}
// Keep project-specific routing and feature choices in a server-only binding.
export function profile(raw?: string): ServiceProfile | undefined {
  try {
    const value = JSON.parse(raw || '')
    if (typeof value.path !== 'string' || !/^\/api\/[a-z0-9-]+\/v\d+\/projects$/.test(value.path)) return
    if (!value.properties || typeof value.properties !== 'object' || Array.isArray(value.properties))
      return
    if (
      Object.keys(value.properties).some((k) => !['parameters', 'advanced_features', 'llm'].includes(k))
    )
      return
    if (
      value.idleSeconds !== undefined &&
      (!Number.isInteger(value.idleSeconds) || value.idleSeconds <= 0 || value.idleSeconds > 600)
    )
      return
    return value as ServiceProfile
  } catch {
    return
  }
}
