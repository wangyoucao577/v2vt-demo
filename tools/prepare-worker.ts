// Run only in the owner-dispatched production job. No packages or application code are loaded.
type RequestFn = (url: string, init: RequestInit) => Promise<Response>
type WorkerInfo = {
  id?: string
  name?: string
  subdomain?: { enabled?: boolean; previews_enabled?: boolean }
  references?: { domains?: unknown[] }
}

const name = 'tingyi'

export async function prepareWorker(env: NodeJS.ProcessEnv, request: RequestFn) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token, SITE_HOST: host } = env
  if (
    env.GITHUB_ACTIONS !== 'true' ||
    env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    env.GITHUB_REF !== 'refs/heads/main' ||
    env.GITHUB_RUN_ATTEMPT !== '1' ||
    !env.GITHUB_REPOSITORY_OWNER ||
    env.GITHUB_REPOSITORY_OWNER !== env.GITHUB_ACTOR ||
    env.GITHUB_REPOSITORY_OWNER !== env.GITHUB_TRIGGERING_ACTOR
  )
    throw Error('Expected an owner dispatch on main')
  if (!account || !/^[0-9a-f]{32}$/.test(account) || !token || !host)
    throw Error('Incomplete production environment')

  const base = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/workers'
  async function call<T>(path: string, body?: object): Promise<T | null> {
    const response = await request(base + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = (await response.json()) as {
      success?: boolean
      result?: T | null
      errors?: { code?: number }[]
    }
    if (
      path === '/workers/' + name &&
      response.status === 404 &&
      data?.success === false &&
      data.result == null &&
      Array.isArray(data.errors) &&
      data.errors.length === 1 &&
      data.errors[0]?.code === 10007
    )
      return null
    if (!response.ok || data?.success !== true || data.result == null || data.errors?.length)
      throw Error('Cloudflare request failed')
    return data.result
  }

  const subdomain = (await call<{ subdomain: string }>('/subdomain'))?.subdomain
  if (
    typeof subdomain !== 'string' ||
    !/^[a-z0-9-]+$/.test(subdomain) ||
    host !== name + '.' + subdomain + '.workers.dev'
  )
    throw Error('Unexpected account subdomain')
  if ((await call('/workers/' + name)) !== null) throw Error('Worker already exists')

  // This collection accepts create-only POST. A concurrent creation causes a conflict.
  const created = await call<WorkerInfo>('/workers', {
    name,
    subdomain: { enabled: false, previews_enabled: false },
    observability: { enabled: false },
    logpush: false,
    tags: [],
    tail_consumers: [],
  })
  if (typeof created?.id !== 'string' || !/^[a-f0-9]{32}$/.test(created.id) || created.name !== name)
    throw Error('Missing Worker identity')
  const path = '/workers/' + created.id
  const saved = await call<WorkerInfo>(path)
  if (
    saved?.id !== created.id ||
    saved.name !== name ||
    saved.subdomain?.enabled !== false ||
    saved.subdomain.previews_enabled !== false ||
    saved.references?.domains?.length
  )
    throw Error('Worker isolation unconfirmed')
  const versions = await call(path + '/versions')
  if (!Array.isArray(versions) || versions.length !== 0) throw Error('Expected no Worker versions')
}

if (import.meta.main) {
  try {
    await prepareWorker(process.env, fetch)
    console.log('Verified an empty Worker with workers.dev and preview URLs disabled.')
  } catch {
    // A failed read after POST may mean the Worker exists. Never retry or dump a response.
    console.error('Preparation not confirmed. Inspect the account, Worker and routing before retrying.')
    process.exitCode = 1
  }
}
