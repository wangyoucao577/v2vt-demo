import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

export async function demoHtml() {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8')
  const result = await build({
    entryPoints: [fileURLToPath(new URL('./demo.ts', import.meta.url))],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    write: false,
  })
  return html.replace('/* demo */', () => result.outputFiles[0].text)
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.stdout.write(await demoHtml())
