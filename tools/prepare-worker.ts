// Run only in the owner-dispatched production job. No packages or application code are loaded.
type RequestFn = (url: string, init: RequestInit) => Promise<Response>
type WorkerInfo = {
  id?: string
  name?: string
  subdomain?: { enabled?: boolean; previews_enabled?: boolean }
  references?: { domains?: unknown[] }
}
type Version = { id?: string; number?: number }
type Deployment = { versions?: { version_id: string; percentage: number }[] }

const name = 'tingyi'
const denyModule = 'export default { fetch() { return new Response(null, { status: 403 }) } }'

function requirePrivate(worker: WorkerInfo | null): asserts worker is WorkerInfo & { id: string } {
  if (
    typeof worker?.id !== 'string' ||
    !/^[a-f0-9]{32}$/.test(worker.id) ||
    worker.name !== name ||
    worker.subdomain?.enabled !== false ||
    worker.subdomain.previews_enabled !== false ||
    worker.references?.domains?.length
  )
    throw Error('Worker isolation unconfirmed')
}

export async function prepareWorker(env: NodeJS.ProcessEnv, request: RequestFn) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token, SITE_HOST: host } = env
  const mode = env.WORKER_PREPARATION
  if (mode !== 'create' && mode !== 'initialize') throw Error('Select one preparation')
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
  let worker = await call<WorkerInfo>('/workers/' + name)
  if (mode === 'create') {
    if (worker !== null) throw Error('Worker already exists')
    // A concurrent creation causes a conflict. Never replace an existing Worker.
    worker = await call<WorkerInfo>('/workers', {
      name,
      subdomain: { enabled: false, previews_enabled: false },
      observability: { enabled: false },
      logpush: false,
      tags: [],
      tail_consumers: [],
    })
  }
  requirePrivate(worker)
  const id = worker.id
  const path = '/workers/' + id
  async function inspect() {
    const saved = await call<WorkerInfo>(path)
    requirePrivate(saved)
    if (saved.id !== id) throw Error('Worker identity changed')
    return call<Version[]>(path + '/versions')
  }
  const versions = await inspect()
  if (!Array.isArray(versions) || versions.length !== 0) throw Error('Expected no Worker versions')
  if (mode === 'create') return

  // Target the immutable ID. This endpoint creates a version without changing routes.
  const first = await call<Version>(path + '/versions?deploy=true', {
    compatibility_date: '2026-06-01',
    main_module: 'deny.js',
    modules: [
      {
        name: 'deny.js',
        content_type: 'application/javascript+module',
        content_base64: Buffer.from(denyModule).toString('base64'),
      },
    ],
    bindings: [],
  })
  if (first?.number !== 1 || !first.id) throw Error('Unexpected initial version')
  const after = await inspect()
  if (!Array.isArray(after) || after.length !== 1 || after[0]?.id !== first.id)
    throw Error('Initial version unconfirmed')
  const history = await call<{ deployments: Deployment[] }>('/scripts/' + name + '/deployments')
  const traffic = history?.deployments?.[0]?.versions
  if (traffic?.length !== 1 || traffic[0].version_id !== first.id || traffic[0].percentage !== 100)
    throw Error('Active version unconfirmed')
}

if (import.meta.main) {
  try {
    await prepareWorker(process.env, fetch)
    console.log('Verified private Worker preparation with workers.dev and preview URLs disabled.')
  } catch {
    // A failed read after POST may mean the Worker exists. Never retry or dump a response.
    console.error('Preparation not confirmed. Inspect the account, Worker and routing before retrying.')
    process.exitCode = 1
  }
}
