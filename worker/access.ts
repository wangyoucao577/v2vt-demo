import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose'

export interface AccessSettings {
  ACCESS_ISSUER?: string
  ACCESS_AUD?: string
  ACCESS_EMAIL?: string
  TEST_CLIENT_ID?: string
  HEALTH_CLIENT_ID?: string
  SITE_HOST?: string
}
export type Actor = 'owner' | 'member' | 'health' | 'test'
export function authorizeClaims(p: JWTPayload, env: AccessSettings): Actor | undefined {
  if (typeof p.exp !== 'number' || p.type !== 'app') return
  if (p.common_name) {
    if (p.common_name === env.HEALTH_CLIENT_ID) return 'health'
    if (p.common_name === env.TEST_CLIENT_ID) return 'test'
    return
  }
  if (
    p.sub &&
    env.ACCESS_EMAIL &&
    typeof p.email === 'string' &&
    p.email.toLowerCase() === env.ACCESS_EMAIL.trim().toLowerCase()
  )
    return 'owner'
}
const keys = new Map<string, ReturnType<typeof createRemoteJWKSet>>()
export async function identify(req: Request, env: AccessSettings) {
  const issuer = env.ACCESS_ISSUER
  const jwt = req.headers.get('Cf-Access-Jwt-Assertion')
  const u = new URL(req.url)
  if (
    !issuer ||
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) ||
    !env.ACCESS_AUD ||
    !jwt ||
    u.protocol !== 'https:' ||
    u.host !== env.SITE_HOST
  )
    return
  let jwks = keys.get(issuer)
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer))
    keys.set(issuer, jwks)
  }
  try {
    const { payload } = await jwtVerify(jwt, jwks, {
      issuer,
      audience: env.ACCESS_AUD,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat', 'aud', 'iss'],
    })
    const role = authorizeClaims(payload, env)
    if (!role) return
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(role + '|' + (payload.common_name || payload.sub)),
    )
    return {
      role,
      subject: Array.from(new Uint8Array(digest))
        .map((x) => x.toString(16).padStart(2, '0'))
        .join(''),
    }
  } catch {
    return
  }
}
