// Codes live in local history, labels are translated at display time.
export const connectionLabels = {
  offline: 'Network offline',
  rtc: 'RTC audio disconnected',
  rtm: 'RTM captions disconnected',
  both: 'RTC audio and RTM captions disconnected',
} as const

export type Disconnect = keyof typeof connectionLabels
export type GapKind = Disconnect | 'resume'
export type Timeline = {
  gaps: number[]
  // One optional reason per start/end pair. Older records have only timestamps.
  gapKinds?: GapKind[]
}

// Called only after the engine has connected. A transition without
// a confirmed disconnect or a confirmed recovery must leave the timeline alone.
export function connectionState(online: boolean, rtc: string, rtm?: string): Disconnect | 'connected' | undefined {
  if (!online) return 'offline'
  const audio = ['DISCONNECTED', 'RECONNECTING', 'CONNECTING'].includes(rtc)
  if (rtm === undefined) return audio ? 'rtc' : rtc === 'CONNECTED' ? 'connected' : undefined
  const captions = ['DISCONNECTED', 'CONNECTING', 'SUSPENDED', 'FAILED'].includes(rtm)
  if (audio && captions) return 'both'
  if (audio) return 'rtc'
  if (captions) return 'rtm'
  if (rtc === 'CONNECTED' && rtm === 'CONNECTED') return 'connected'
}

export function recordConnection(record: Timeline, cause: GapKind | undefined, now: number) {
  const index = Math.floor(record.gaps.length / 2)
  if (record.gaps.length % 2 === 0) {
    if (!cause) return false
    record.gaps.push(now)
    record.gapKinds ??= []
    record.gapKinds[index] = cause
    return true
  }
  if (!cause) {
    record.gaps.push(now)
    return true
  }
  // One interval for overlapping outages. Offline takes precedence over its SDK symptoms.
  const prior = record.gapKinds?.[index]
  if (!prior || !record.gapKinds || cause === 'resume' || prior === cause || prior === 'offline') return false
  const combined = cause === 'offline' || prior === 'resume' ? cause : 'both'
  if (prior === combined) return false
  record.gapKinds[index] = combined
  return true
}

export function gapLabel(kind?: GapKind) {
  if (kind === 'resume') return 'Session interrupted'
  return kind ? connectionLabels[kind] : 'Possible gap'
}
