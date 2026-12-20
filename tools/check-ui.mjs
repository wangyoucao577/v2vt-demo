import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'

const child = spawn(process.execPath, ['tools/serve.mjs', '--port', '4182'], { stdio: 'inherit' })
try {
  let ready = false
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw Error('Test server exited')
    try {
      const r = await fetch('http://127.0.0.1:4182/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:4182', 'X-TingYi': '1' },
        body: '{}',
      })
      if (r.ok && !(await r.json()).enabled) {
        ready = true
        break
      }
    } catch {}
    await wait(200)
  }
  if (!ready) throw Error('Local server was not ready')
  const test = spawn(process.execPath, ['tests/ui.mjs'], {
    stdio: 'inherit',
    env: { ...process.env, TEST_PORT: '4182' },
  })
  const [status] = await once(test, 'exit')
  if (status !== 0) process.exitCode = 1
} finally {
  if (child.exitCode === null) {
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    await exited
  }
}
