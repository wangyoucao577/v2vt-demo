import type { IAgoraRTCClient, ILocalAudioTrack } from 'agora-rtc-sdk-ng'
import type { RTMClient, RTMEvents } from 'agora-rtm-sdk'
import { Problem, type Ticket } from './api.ts'
import { captionFrom, type Caption } from './core.ts'
import { decodeStt, type Scope } from './stt.ts'
import type { Modules } from './sdk.ts'

export type Stats = Record<string, string | number>

function initialize<T>(create: () => T): T {
  try {
    return create()
  } catch (error) {
    const code = error instanceof TypeError ? 'TypeError' : 'Initialization failed'
    throw new Problem(code + ' · Reload the page or update your browser.')
  }
}

export function createRtc(RTC: Modules['RTC']) {
  return initialize(() => RTC.createClient({ mode: 'rtc', codec: 'vp8' }))
}
export function within<T>(p: Promise<T>, ms: number, phase: string) {
  let timer: number
  return Promise.race([
    p,
    new Promise<never>((_, fail) => {
      timer = window.setTimeout(() => fail(new Problem(phase + ' timed out')), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}
export class Transport {
  client?: IAgoraRTCClient
  private link?: RTMClient
  private local?: ILocalAudioTrack
  private leaving?: Promise<void>
  private source?: typeof import('agora-rtc-sdk-ng').default
  private ended = false
  private active = false
  private stt = false
  private decoding = Promise.resolve()
  private queued = 0
  private channel = ''
  private agent = ''
  private stream = ''
  private report: (s: string) => void
  readonly metrics: Stats = {
    RTC: 'Idle',
    RTM: 'Idle',
    subscription: 'None',
    publication: 'None',
    messages: 0,
    invalid: 0,
    filtered: 0,
    original: 0,
    translation: 0,
    reconnects: 0,
  }
  lastMessage = 0
  lastOriginal = 0
  lastTranslation = 0
  lastSent = 0
  constructor(
    private accept: (event: Caption) => void,
    report: (s: string) => void,
    private expires: () => void = () => {},
    private connectionChanged: () => void = () => {},
  ) {
    this.report = report
  }
  private count(k: string) {
    this.metrics[k] = Number(this.metrics[k] ?? 0) + 1
  }
  private message = (e: RTMEvents.MessageEvent) => {
    if (this.ended) return
    this.count('messages')
    if (e.channelName !== this.channel || String(e.publisher) !== this.agent) {
      this.count('filtered')
      this.metrics.filter = e.channelName !== this.channel ? 'channel' : 'publisher'
      return
    }
    try {
      const raw =
        typeof e.message === 'string'
          ? e.message
          : new TextDecoder('utf-8', { fatal: true }).decode(e.message)
      if (raw.length > 131072) throw Error()
      const obj = JSON.parse(raw)
      const event = captionFrom(obj)
      if (!event) {
        this.count('invalid')
        this.metrics.format = 'Unknown event shape'
        return
      }
      if (obj.user_id != null && String(obj.user_id) !== this.stream) {
        this.count('filtered')
        this.metrics.filter = 'speaker'
        return
      }
      this.deliver(event)
    } catch {
      this.count('invalid')
    }
  }
  private deliver(event: Caption) {
    this.count(event.side)
    if (event.final) this.count(event.side + 'Final')
    this.lastMessage = performance.now()
    this.metrics.lastCaptionAt = event.received
    if (event.side === 'original') this.lastOriginal = this.lastMessage
    else this.lastTranslation = this.lastMessage
    this.accept(event)
  }
  private receiveStt(scope: Scope, sender: string | number, bytes: Uint8Array) {
    if (this.ended) return
    this.count('messages')
    if (String(sender) !== this.agent) {
      this.count('filtered')
      this.metrics.filter = 'publisher'
      return
    }
    if (bytes.length > 65536 || this.queued >= 64) {
      this.count('invalid')
      return
    }
    const received = Date.now()
    this.queued++
    // Decompression is asynchronous. Preserve the order of interim updates.
    this.decoding = this.decoding.then(async () => {
      try {
        const event = await decodeStt(bytes, scope, received)
        if (this.ended) return
        if (event) this.deliver(event)
        else this.count('filtered')
      } catch {
        this.count('invalid')
      } finally {
        this.queued--
      }
    })
  }
  private state = (e: RTMEvents.LinkStateEvent) => {
    this.metrics.RTM = e.currentState
    this.connectionChanged()
  }
  async connect(
    t: Ticket,
    track: MediaStreamTrack,
    { RTC, RTM }: Modules,
    scope: Pick<Scope, 'source' | 'target' | 'run'>,
  ) {
    if (this.ended) return
    this.source = RTC
    const m = this.metrics
    this.channel = t.channel
    this.stream = String(t.uid)
    this.agent = String(t.agent)
    this.report('Initializing RTC')
    const rtc = (this.client = createRtc(RTC))
    rtc.on('connection-state-change', (s) => {
      m.RTC = s
      if (s === 'RECONNECTING') this.count('reconnects')
      this.connectionChanged()
    })
    rtc.on('token-privilege-will-expire', this.expires)
    rtc.on('token-privilege-did-expire', this.expires)
    rtc.on('network-quality', (q) => (m.uplinkQuality = q.uplinkNetworkQuality))
    this.stt = t.engine === 'stt'
    if (this.stt) {
      delete m.RTM
      delete m.subscription
      const receiver = { ...scope, bot: t.agent, uid: t.uid, channel: t.channel }
      rtc.on('stream-message', (uid, bytes) => this.receiveStt(receiver, uid, bytes))
    } else {
      if (!RTM || !t.rtm) throw new Problem('Session expired')
      this.report('Initializing RTM')
      const rtm = (this.link = initialize(
        () => new RTM(t.appId, this.stream, { logUpload: false, logLevel: 'none' }),
      ))
      rtm.addEventListener('message', this.message)
      rtm.addEventListener('tokenPrivilegeWillExpire', this.expires)
      rtm.addEventListener('linkState', this.state)
      this.report('Signing in to RTM')
      const login = performance.now()
      await within(
        rtm.login({ token: t.rtm }).then(async () => {
          if (this.ended) await rtm.logout().catch(() => {})
        }),
        12000,
        'RTM login',
      )
      if (this.ended) return
      m.loginMs = Math.round(performance.now() - login)
      m.RTM = 'CONNECTED'
      this.report('Subscribing to captions')
      const sub = performance.now()
      await within(rtm.subscribe(t.channel), 10000, 'RTM subscription')
      if (this.ended) return
      m.subscription = 'Active'
      m.subscribeMs = Math.round(performance.now() - sub)
    }
    this.report('Joining RTC')
    const join = performance.now()
    await within(
      rtc.join(t.appId, t.channel, t.rtc, t.uid).then(async () => {
        if (this.ended) await rtc.leave().catch(() => {})
      }),
      15000,
      'RTC join',
    )
    if (this.ended) return
    m.joinMs = Math.round(performance.now() - join)
    m.RTC = rtc.connectionState
    this.report('Publishing microphone')
    const pub = performance.now()
    this.local = RTC.createCustomAudioTrack({
      mediaStreamTrack: track,
      encoderConfig: 'speech_standard',
    })
    await within(rtc.publish(this.local), 12000, 'RTC publish')
    if (this.ended) return
    this.active = true
    m.publication = 'Published'
    m.publishMs = Math.round(performance.now() - pub)
  }
  async renew(t: Ticket) {
    if (this.ended || !this.client) return
    if (
      this.channel !== t.channel ||
      this.stt !== (t.engine === 'stt') ||
      String(t.uid) !== this.stream ||
      String(t.agent) !== this.agent
    )
      throw new Problem('Session expired')
    if (this.client.connectionState === 'DISCONNECTED' || this.metrics.RTM === 'FAILED')
      throw new Problem('Session expired')
    if (this.stt) await this.client.renewToken(t.rtc)
    else {
      if (!this.link || !t.rtm) throw new Problem('Session expired')
      await Promise.all([this.client.renewToken(t.rtc), this.link.renewToken(t.rtm)])
    }
    this.count('renewals')
  }
  async replace(track: MediaStreamTrack) {
    if (!this.client || !this.local || !this.source || !this.active)
      throw new Problem('Audio is not published')
    const rtc = this.client,
      previous = this.local
    const next = this.source.createCustomAudioTrack({
      mediaStreamTrack: track,
      encoderConfig: 'speech_standard',
    })
    try {
      await rtc.unpublish(previous)
      try {
        await rtc.publish(next)
      } catch (e) {
        if (!this.ended) await rtc.publish(previous)
        throw e
      }
      if (this.ended) {
        next.close()
        return
      }
      this.local = next
      previous.close()
    } catch (e) {
      next.close()
      throw e
    }
  }
  sample() {
    if (!this.active || !this.client) return
    const m = this.metrics,
      s = this.client.getLocalAudioStats()
    if ((s.sendBytes ?? 0) > Number(m.bytes ?? 0)) this.lastSent = performance.now()
    m.bps = s.sendBitrate ?? 0
    m.packets = s.sendPackets ?? 0
    m.bytes = s.sendBytes ?? 0
    m.loss = s.currentPacketLossRate ?? 'Unavailable'
    m.rttMs = s.sendRttMs ?? 'Unavailable'
  }
  unpublish() {
    return (this.leaving ??= this.leaveAudio())
  }
  private async leaveAudio() {
    this.active = false
    const t = this.local
    this.local = undefined
    const rtc = this.client
    if (t) {
      if (this.stt && rtc && !this.ended) {
        // Stay in RTC briefly for final captions after microphone capture ends.
        try {
          await within(rtc.unpublish(t), 1500, 'Unpublish')
        } catch {
          this.count('unpublishErrors')
        }
      }
      t.close()
      this.metrics.publication = 'Closed'
    }
    if (!this.stt) await this.leaveRtc()
  }
  private async leaveRtc() {
    const rtc = this.client
    if (!rtc) return
    const begin = performance.now()
    try {
      await rtc.leave()
      this.metrics.RTC = rtc.connectionState
    } finally {
      this.metrics.leaveMs = Math.round(performance.now() - begin)
      rtc.removeAllListeners()
    }
  }
  async close() {
    if (this.stt) {
      this.client?.removeAllListeners()
      await this.decoding
    }
    this.ended = true
    const link = this.link
    this.link = undefined
    link?.removeEventListener('message', this.message)
    link?.removeEventListener('tokenPrivilegeWillExpire', this.expires)
    link?.removeEventListener('linkState', this.state)
    const results = await Promise.allSettled([
      this.unpublish().then(() => (this.stt ? this.leaveRtc() : undefined)),
      (async () => {
        if (!link) return
        const begin = performance.now()
        // Logout clears the channel subscriptions as well as the connection.
        try {
          await link.logout()
          this.metrics.subscription = 'Closed'
          this.metrics.RTM = 'Logged out'
        } finally {
          this.metrics.logoutMs = Math.round(performance.now() - begin)
        }
      })(),
    ])
    if (results.some((r) => r.status === 'rejected')) throw new Problem('SDK cleanup failed')
  }
}
