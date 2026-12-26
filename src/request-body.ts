const hidden = '[REDACTED]'
export function credentialField(key: string) {
  const words = key
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-z0-9]+/gi, '_')
    .toLowerCase()
  return (
    /(?:^|_)(?:key|token|secret|password|passwd|passphrase|certificate|credentials?|authorization|cookies?)$/.test(
      words,
    ) ||
    /(?:^|_)(?:access_?key_?id|apikey|clientsecret|appcertificate|privatekey|accesskey|secretaccesskey|(?:access|refresh|pubbot|rtc|rtm|auth|id)token)$/.test(words)
  )
}

// This receives the already serialized JSON request. Preserve every ordinary
// value, including vocabulary and identifiers, and mask only credential fields.
export function redactRequest(body: unknown): string {
  return JSON.stringify(body, (key, value) => (credentialField(key) ? hidden : value), 2)
}

export type CaptureRequest = (body: string, url: string) => Promise<void>
