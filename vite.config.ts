import { defineConfig } from 'vite'
export default defineConfig({
  envDir: false,
  define: { __VERSION__: JSON.stringify(process.env.GITHUB_SHA?.slice(0, 10) || '0.2.0-local') },
  build: { target: 'es2022', sourcemap: false },
})
