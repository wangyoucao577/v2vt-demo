import { readdir, readFile, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { minutesOnDay } from '../worker/lifecycle.ts'

const folder = process.argv[2]
const nextMinutes = Number(process.argv[3] || 0)
if (!folder || !Number.isFinite(nextMinutes) || nextMinutes < 0)
  throw Error('Provide state directory and projected minutes')
const st = await lstat(folder)
if (!st.isDirectory() || st.mode & 0o077) throw Error('Expected private state directory')
const runs = await Promise.all(
  (await readdir(folder))
    .filter((f) => /^[a-f0-9]{32}\.json$/.test(f))
    .map(async (f) => JSON.parse(await readFile(join(folder, f), 'utf8'))),
)
const now = Date.now()
const totals = minutesOnDay(runs, now)
const unresolved = runs.filter((r) => r.submitted && !['rejected', 'stopped'].includes(r.phase))
console.log(
  JSON.stringify(
    {
      day: new Date(now + 8 * 3600000).toISOString().slice(0, 10),
      timeZone: 'Asia/Shanghai',
      seconds: Math.round(totals.minutes * 60),
      nonExact: totals.unknown,
      confirmed: runs.filter((r) => r.phase === 'stopped').length,
      rejected: runs.filter((r) => r.phase === 'rejected').length,
      unresolved: unresolved.length,
      projectedMinutes: nextMinutes,
      warning:
        totals.minutes > 180
          ? 'OVER LIMIT'
          : totals.minutes + nextMinutes > 180
            ? 'WOULD EXCEED 180 MIN'
            : '',
    },
    null,
    2,
  ),
)
if (unresolved.length) process.exitCode = 1
