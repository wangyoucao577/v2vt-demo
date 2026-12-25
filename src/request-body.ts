const hidden = '[REDACTED]'
function credentialField(key: string) {
  const words = key
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-z0-9]+/gi, '_')
    .toLowerCase()
  return (
    /(?:^|_)(?:key|token|secret|password|passwd|passphrase|certificate|credentials?|authorization|cookies?)$/.test(
      words,
    ) || /(?:^|_)(?:access_key_id|client_secret|private_key|secret_access_key)$/.test(words)
  )
}

// This receives the already serialized JSON request. Preserve every ordinary
// value, including vocabulary and identifiers, and mask only credential fields.
export function redactRequest(body: unknown): string {
  return JSON.stringify(body, (key, value) => (credentialField(key) ? hidden : value), 2)
}

export type CaptureRequest = (body: string, url: string) => Promise<void>
