import { Miniflare } from 'miniflare'
import { build } from 'esbuild'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
export async function localWorker(o, env, state, origin = 'http://127.0.0.1') {
  const guard = randomUUID()
  const bundle = await build({
    entryPoints: ['worker/index.ts'],
    format: 'esm',
    bundle: true,
    banner: {
      js: `import cryptoModule from 'node:crypto'; import zlibModule from 'node:zlib'; import * as bufferModule from 'node:buffer';
    function require(name) { if(name==='crypto')return cryptoModule; if(name==='zlib')return zlibModule; if(name==='buffer')return bufferModule; throw Error('Unsupported runtime module') }`,
    },
    platform: 'node',
    target: 'es2022',
    write: false,
    external: ['node:*', 'crypto', 'zlib', 'buffer'],
    plugins: o.adapter
      ? [
          {
            name: 'adapter',
            setup: (b) =>
              b.onResolve({ filter: /^\.\/provider\.ts$/ }, () => ({ path: resolve(o.adapter) })),
          },
        ]
      : [],
  })
  const mf = new Miniflare({
    host: '127.0.0.1',
    port: 0,
    inspectorPort: undefined,
    modules: true,
    compatibilityDate: '2026-06-01',
    compatibilityFlags: ['nodejs_compat'],
    script: bundle.outputFiles[0].text,
    bindings: { ...env, LOCAL_GUARD: guard, ENABLE_AGENT: o.live ? 'yes' : 'no' },
    durableObjects: { RUNS: { className: 'Session', useSQLite: true } },
    durableObjectsPersist: state ? resolve(state, 'objects') : false,
  })
  await mf.ready
  const act = async (op, data) => {
    const response = await mf.dispatchFetch(origin + '/api/' + op, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Local-Guard': guard },
      body: JSON.stringify(data),
    })
    return { status: response.status, body: await response.json() }
  }
  return { act, mf }
}
