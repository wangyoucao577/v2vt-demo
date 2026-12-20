// No outbound network. Model an accepted request with a lost response.
export const available = true
const starts = new Map()
const stopped = new Set()
export async function request(op, r) {
  const id = 'test-' + r.id
  if (op === 'join') {
    if (starts.has(id)) throw Error('double submission')
    starts.set(id, 1)
    if (r.source === 'auto') return { http: 0 }
    return { http: 200, id, state: 'RUNNING', started: Date.now() }
  }
  if (!starts.has(id)) return { http: 404 }
  if (op === 'find') return { http: 200, id }
  if (op === 'leave') {
    stopped.add(id)
    return { http: 200 }
  }
  if (op === 'query') return { http: 200, id, state: stopped.has(id) ? 'STOPPED' : 'RUNNING' }
  return { http: 400 }
}
