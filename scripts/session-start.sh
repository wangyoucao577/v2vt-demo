#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export npm_config_update_notifier=false
help='Check the repository and shell environment.'
trap 'echo "Session startup failed. $help" >&2' ERR

help='Install or select Node 24, npm and Python 3, then retry.'
command -v node >/dev/null
command -v npm >/dev/null
command -v python3 >/dev/null
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || major === 22 && minor < 18) process.exit(1)'

help='Set TINGYI_PRIVATE_DIR for this session and inspect unresolved task records. Do not start a paid test.'
scripts/agent-reaper
help='Restore dependencies with npm ci --ignore-scripts in the checkout, then retry.'
test -x node_modules/.bin/tsc && test -x node_modules/.bin/vite || { echo "$help" >&2; exit 1; }
help='Compare the harness with main, fix the reported item or redaction issue, then run scripts/check-harness.py.'
scripts/check-harness.py
help='Resolve the reported TypeScript diagnostics and rerun npm run typecheck.'
npm run typecheck
help='Fix the failing local tests and rerun npm test.'
npm test
help='Fix the local build errors and rerun npm run build.'
npm run build
help='Check Chrome and loopback port 4182, fix the failing check and rerun npm run test:ui.'
npm run test:ui
help='Check that port 4173 is available for the unconfigured preview. Run npm start to inspect server errors.'
node --input-type=module <<'JS'
import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
const origin='http://127.0.0.1:4173'
async function ready(){
  let response
  try {
    response=await fetch(origin+'/api/config',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(1500),
      headers:{Origin:origin,'Content-Type':'application/json','X-TingYi':'1'},body:'{}'
    })
  } catch(error) {
    if(error.cause?.code==='ECONNREFUSED')return false
    throw new Error('Local preview did not respond safely')
  }
  const config=response.ok && await response.json().catch(()=>null)
  if(!config?.local || config.enabled!==false || config.configured!==false)
    throw new Error('Port 4173 is not an unconfigured TingYi preview')
  return true
}
if(!await ready()){
  const server=spawn(process.execPath,['tools/serve.mjs'],{detached:true,stdio:'ignore'})
  server.unref()
  try {
    for(let i=0;!await ready();i++){
      if(i>=50||server.exitCode!==null)throw new Error('Preview failed to start')
      await delay(200)
    }
  } catch(error) {
    if(server.exitCode===null)server.kill('SIGTERM')
    throw error
  }
}
console.log('Local preview ready at '+origin+' (live translation disabled).')
JS
