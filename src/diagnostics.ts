import type { Session } from './session.ts'
import { isSource } from './languages.ts'
import { isKnownMessage, locale, localText } from './i18n.ts'
import { startCode } from './startup.ts'

// Keep these outside the report groups, including for first-no-caption snapshots.
export const identifiers = ['appId', 'agent', 'channel', 'uid'] as const
export const groups = [
  [
    'Input and capture',
    'access',
    'track',
    'sampleRate',
    'windows',
    'nonzero',
    'rms',
    'peak',
    'switches',
    'wakeLock',
    'inputMs',
  ],
  [
    'RTC',
    'RTC',
    'publication',
    'bps',
    'bytes',
    'packets',
    'loss',
    'rttMs',
    'uplinkQuality',
    'reconnects',
    'joinMs',
    'publishMs',
    'leaveMs',
  ],
  [
    'RTM',
    'RTM',
    'subscription',
    'messages',
    'lastCaptionAt',
    'invalid',
    'filtered',
    'filter',
    'loginMs',
    'subscribeMs',
    'logoutMs',
  ],
  [
    'Captions and storage',
    'original',
    'translation',
    'originalFinal',
    'translationFinal',
    'duplicate',
    'revision',
    'stale',
    'conflict',
    'commits',
    'unsaved',
    'gaps',
  ],
  [
    'Service and timing',
    'remote',
    'remoteSubscription',
    'remoteAudio',
    'serverState',
    'startHttp',
    'startError',
    'startReason',
    'stopHttp',
    'response',
    'stopProof',
    'reason',
    'sdk',
    'sdkMs',
    'prepareMs',
    'startMs',
    'readyMs',
    'stopMs',
    'renewals',
  ],
]
const labels: Record<string, [string, string]> = {
  appId: ['App ID', 'App ID'],
  access: ['Last microphone request', '最近一次麦克风授权请求'],
  track: ['Audio track', '音轨状态'],
  sampleRate: ['Sample rate · Hz', '采样率 · Hz'],
  windows: ['Analysis windows', '分析窗口'],
  nonzero: ['Nonzero samples', '非零样本'],
  rms: ['RMS', '均方根（RMS）'],
  peak: ['Peak', '峰值'],
  switches: ['Device changes', '切换设备'],
  wakeLock: ['Wake lock', '常亮锁'],
  inputMs: ['Input · ms', '采音 · ms'],
  uid: ['RTC / RTM UID', 'RTC / RTM UID'],
  channel: ['Channel', '频道'],
  publication: ['Publication', '发布状态'],
  bps: ['Upload · bps', '上行 · bps'],
  bytes: ['Sent bytes', '已发字节'],
  packets: ['Sent packets', '已发包'],
  loss: ['Packet loss', '丢包率'],
  rttMs: ['RTT · ms', '往返 · ms'],
  uplinkQuality: ['Uplink quality', '上行质量'],
  reconnects: ['Reconnects', '重连次数'],
  joinMs: ['Join · ms', '入会 · ms'],
  publishMs: ['Publish · ms', '发布 · ms'],
  leaveMs: ['Leave · ms', '退出 · ms'],
  subscription: ['Subscription', '订阅状态'],
  messages: ['Messages', '消息数'],
  lastCaptionAt: ['Last valid caption', '最近有效字幕时间'],
  invalid: ['Parse failures', '解析失败'],
  filtered: ['Filtered', '已过滤'],
  filter: ['Filter reason', '过滤原因'],
  loginMs: ['Login · ms', '登录 · ms'],
  subscribeMs: ['Subscribe · ms', '订阅 · ms'],
  logoutMs: ['Logout · ms', '登出 · ms'],
  original: ['Originals', '原文消息'],
  translation: ['Translations', '译文消息'],
  originalFinal: ['Final originals', '原文定稿'],
  translationFinal: ['Final translations', '译文定稿'],
  duplicate: ['Duplicates', '去重'],
  revision: ['Revisions', '修订'],
  stale: ['Stale', '过时'],
  conflict: ['Conflicts', '冲突'],
  commits: ['Saved updates', '已保存更新'],
  unsaved: ['Waiting to save', '待保存'],
  gaps: ['Interruptions', '中断次数'],
  agent: ['Agent ID', 'Agent ID'],
  remote: ['Agent', '远端状态'],
  remoteSubscription: ['Server subscription evidence', '远端订阅证据'],
  remoteAudio: ['Server audio evidence', '远端采音证据'],
  serverState: ['Last confirmed state', '最近确认状态'],
  startHttp: ['Start HTTP', '启动 HTTP'],
  startError: ['Start error', '启动错误码'],
  startReason: ['Start reason', '启动异常原因'],
  stopHttp: ['Stop HTTP', '停止 HTTP'],
  response: ['Latest HTTP', '最近 HTTP'],
  stopProof: ['Stop evidence', '停止依据'],
  reason: ['Reason', '原因'],
  sdk: ['RTC SDK', 'RTC SDK'],
  sdkMs: ['SDK load · ms', '组件加载 · ms'],
  prepareMs: ['Prepare · ms', '准备 · ms'],
  startMs: ['Agent start · ms', '远端启动 · ms'],
  readyMs: ['Ready · ms', '就绪 · ms'],
  stopMs: ['Stop confirmed · ms', '停止确认 · ms'],
  renewals: ['Token renewals', '凭据更新次数'],
}
export function label(key: string, zh: boolean) {
  return labels[key]?.[zh ? 1 : 0] ?? key
}
// Translate only display states. Identifiers, measurements and exported stats must remain literal.
const stateFields = new Set([
  'access',
  'track',
  'wakeLock',
  'RTC',
  'RTM',
  'publication',
  'subscription',
  'loss',
  'rttMs',
  'filter',
  'remote',
  'remoteSubscription',
  'remoteAudio',
  'serverState',
  'startReason',
  'stopProof',
])
export function displayValue(key: string, value: string | number | undefined) {
  if (key === 'lastCaptionAt' && typeof value === 'number') return new Date(value).toLocaleString(locale())
  return typeof value === 'string' && stateFields.has(key) ? localText(value) : value ?? '—'
}
// Exports cannot use localText's fallback to the original string for unknown input.
function exportableText(key: string, value: string) {
  if (key === 'startError') return !!startCode(value)
  if (key === 'sdk') return /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value)
  if (key === 'rms' || key === 'peak') return /^[01]\.\d{4,5}$/.test(value)
  return stateFields.has(key) && isKnownMessage(value)
}
function safeStats(stats: Record<string, string | number>) {
  const safe: Record<string, string | number> = {}
  for (const k of groups.flatMap((g) => g.slice(1))) {
    if (k === 'reason' || identifiers.some((id) => id === k)) continue
    const value = stats[k]
    if (typeof value === 'number' && Number.isFinite(value)) safe[k] = value
    else if (typeof value === 'string' && exportableText(k, value)) safe[k] = value
  }
  return safe
}
export function report(s: Session) {
  const alert = s.firstNoCaptions
  return JSON.stringify(
    {
      at: new Date().toISOString(),
      version: __VERSION__,
      rtc: '4.24.10',
      engine: s.engine === 'stt' ? 'stt' : 'v2vt',
      rtm: s.engine === 'stt' ? undefined : '2.3.0',
      browser: navigator.userAgent.match(/(?:Chrome|Version|Firefox|Edg)\/[\d.]+/g),
      platform: navigator.userAgent.match(/(?:Mac OS X|iPhone OS|Windows NT|Android) [\d_.]+/)?.[0],
      phase: localText(isKnownMessage(s.phase) ? s.phase : 'Unknown'),
      network: navigator.onLine ? 'online' : 'offline',
      stats: safeStats(s.stats),
      firstNoCaptions: alert && {
        at: new Date(alert.time).toISOString(),
        source: isSource(alert.source) ? alert.source : undefined,
        target: isSource(alert.target) ? alert.target : undefined,
        stats: safeStats(alert.stats),
      },
      events: s.events
        .filter((e) => isKnownMessage(e.text))
        .map((e) => ({ time: new Date(e.time).toISOString(), state: localText(e.text) })),
    },
    null,
    2,
  )
}
