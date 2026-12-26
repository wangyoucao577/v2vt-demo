import { activeVocabulary } from './vocabulary.ts'
import { loadVocabulary } from './vocabulary-store.ts'
import { Microphone } from './input.ts'
import { connectionLabels, connectionState, recordConnection } from './connections.ts'
import { Problem, control, safeError, type Ticket } from './api.ts'
import { validDirection, isSource } from './languages.ts'
import type { Config, Engine } from './contract.ts'
import {
  inputStatus,
  merge,
  missingCaptions,
  missingTranslation,
  stalledUpload,
  warning,
  type Caption,
  type Row,
} from './core.ts'
import {
  Queue,
  saveSummary,
  readRun,
  historyList,
  ownRecord,
  renameRecord,
  finished,
  removeRecords,
  type Removal,
  type Summary,
} from './storage.ts'
import { sdkModules, webRtcProblem } from './sdk.ts'
import { Transport, createRtc, within, type Stats } from './transport.ts'
import { terminal, type Run } from '../worker/lifecycle.ts'
import { preference, remember } from './i18n.ts'
import { isStartTimeout, startFailure, startReason, startupStats } from './startup.ts'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const randomId = () => crypto.randomUUID().replaceAll('-', '')
// Give the Worker room for a ten-second Join and its own recovery work.
const startupBudget = 18000
const remaining = (until: number) => Math.max(1, until - performance.now())
const timedOutStart = 'Start timed out. Try again.'
const failedStart = 'Start failed. Try again.'
type Mode = 'mic' | 'link' | 'live'
export class Session {
  config: Config = { configured: false, enabled: false, provider: false }
  checked = ''
  sdkCheck = ''
  startRequest = ''
  startUrl = ''
  joinResponse?: Run['joinResponse']
  phase = 'Ready'
  error = ''
  startIssue = ''
  note = ''
  connectionWarning = ''
  engine: Engine = preference('engine') === 'stt' ? 'stt' : 'v2vt'
  source = preference('source', 'en-US')
  target = preference('target', 'zh-CN')
  device = preference('device')
  devices: MediaDeviceInfo[] = []
  metrics: Stats = {}
  firstNoCaptions?: { time: number; source: string; target: string; stats: Stats }
  input = new Microphone()
  transport?: Transport
  summary?: Summary
  history: Summary[] = []
  hasHistory = false
  store = new Queue()
  rows = new Map<string, Row>()
  changes = 0
  active = false
  switching = false
  stopping = false
  busy = false
  configPending = true
  mode: Mode = 'mic'
  startTime = 0
  elapsed = 0
  events: Array<{ time: number; text: string }> = []
  private accumulated = 0
  private revision = 0
  private pending?: Microphone
  private watch?: number
  private loudSince = 0
  private lastSound = 0
  private agent?: Run
  private heartbeatAt = 0
  private wakeLock?: WakeLockSentinel
  private processing = false
  private renewalAt = Infinity
  private renewing = false
  private failedAt = 0
  private unlock?: () => void
  private summaryError?: number
  private lastWrite = 0
  private startDeadline = 0
  private cleaning = new Set<string>()
  private tab = new BroadcastChannel('tingyi-history')
  private listeners = new Set<() => void>()
  private version = 0
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  snapshot = () => this.version
  notify = () => {
    this.version++
    this.listeners.forEach((f) => f())
  }
  private log(text: string) {
    if (this.events[0]?.text !== text)
      this.events = [{ text, time: Date.now() }, ...this.events.slice(0, 79)]
  }
  private setPhase(text: string) {
    this.phase = text
    this.log(text)
    this.notify()
  }
  get awake() {
    return !!this.wakeLock && !this.wakeLock.released
  }
  get failed() {
    return this.store.failed || this.summaryError !== undefined
  }
  get pendingStop() {
    return this.summary?.stop === 'pending'
  }
  get pendingStart() {
    return this.pendingStop && !!this.summary?.startUnconfirmed
  }
  dismissStartIssue() {
    this.startIssue = ''
    this.notify()
  }
  get interrupted() {
    return !!this.summary?.interrupted && !this.active && !this.stopping && !this.pendingStop
  }
  get sttAvailable() {
    return this.config.configured && this.config.provider
  }
  get vocabularyScope() {
    return this.config.local ? 'local' : this.config.vocabularyScope
  }
  get validPair() {
    return validDirection(this.source, this.target)
  }
  setDirection(source: string, target: string) {
    if (this.configPending || this.busy || this.active || this.stopping || this.interrupted ||
      !validDirection(source, target)) return
    this.source = source
    this.target = target
    remember('source', source)
    remember('target', target)
    this.error = ''
    this.startIssue = ''
    this.notify()
  }
  get engineLocked() {
    return this.configPending || this.active || this.busy || this.stopping ||
      this.interrupted || this.switching || this.sdkCheck === 'Checking…' || this.checked === 'Checking…'
  }
  selectEngine(engine: Engine) {
    if (this.engineLocked || engine === this.engine || (engine === 'stt' && !this.sttAvailable)) return
    this.engine = engine
    remember('engine', engine)
    this.checked = this.sdkCheck = this.error = this.note = ''
    this.startRequest = ''
    this.startUrl = ''
    this.joinResponse = undefined
    this.startIssue = ''
    this.metrics = {}
    this.firstNoCaptions = undefined
    this.notify()
  }
  get stats() {
    const f = this.input.facts
    const track = this.input.track
    return {
      ...this.metrics,
      ...this.transport?.metrics,
      access: this.input.lastAccess,
      track: !track ? 'Off' : track.readyState === 'ended' ? 'Ended' : track.muted ? 'Input muted' : 'Live',
      peak: track ? f.peak.toFixed(4) : this.metrics.peak,
      sampleRate: f.rate || this.metrics.sampleRate || 0,
      windows: f.frames || this.metrics.windows || 0,
      nonzero: f.nonzero || this.metrics.samplesObserved || 0,
      rms: f.level.toFixed(5),
      gaps: Math.ceil((this.summary?.gaps.length ?? 0) / 2),
      commits: this.store.committed,
      unsaved: this.store.unsaved,
      wakeLock: this.awake ? 'On' : 'Off',
      remoteSubscription: 'Unknown',
      remoteAudio: 'Unknown',
    }
  }
  constructor() {
    this.tab.onmessage = () => void this.refresh()
    navigator.mediaDevices?.addEventListener('devicechange', () => void this.list())
    window.addEventListener('offline', () => this.syncConnection())
    window.addEventListener('online', () => {
      if (this.active) {
        this.syncConnection()
        this.heartbeatAt = 0
        void this.input.wake().catch(() => {})
        this.notify()
      }
    })
    window.addEventListener('pagehide', () => {
      if (!this.active) return
      if (this.mode === 'live' && this.summary) {
        this.log('Interrupted')
        this.summary.interrupted = true
        void this.persist()
      }
      this.active = false
      this.revision++
      clearInterval(this.watch)
      this.input.close()
      this.pending?.close()
      void this.transport?.close().catch(() => {})
      void this.store.flush()
      this.release()
    })
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) void this.init()
    })
    document.addEventListener('visibilitychange', () => {
      void this.store.flush()
      if (!this.active) return
      if (document.hidden) {
        void this.persist()
        return
      }
      void this.screen()
      this.heartbeatAt = 0
      void this.input.wake().catch(() => this.notice('Audio paused · resume input'))
      if (this.summary?.last && Date.now() - this.summary.last > 5000) this.notice('Recovering')
      this.notify()
    })
    setInterval(() => {
      if (this.failed) void this.retrySave()
    }, 2000)
  }
  private release() {
    this.unlock?.()
    this.unlock = undefined
    void this.wakeLock?.release().catch(() => {})
    this.wakeLock = undefined
  }
  async refresh() {
    try {
      const snapshot = await historyList()
      this.history = snapshot.records
      this.hasHistory = this.history.length > 0 || snapshot.captionCount > 0
      if (
        !this.active &&
        !this.stopping &&
        !this.store.unsaved &&
        !this.failed
      ) {
        if (this.summary && !this.history.some((x) => x.id === this.summary?.id)) this.clear()
        const last = sessionStorage.getItem('tyLast')
        if (last && !this.history.some((x) => x.id === last)) sessionStorage.removeItem('tyLast')
      }
      return snapshot
    } catch {
      this.error = 'Storage unavailable'
    } finally {
      this.notify()
    }
  }
  async rename(record: Summary, name: string) {
    if (!(await renameRecord(record, name))) return false
    this.tab.postMessage('changed')
    await this.refresh()
    return true
  }
  canRemove(record: Summary) {
    return finished(record) && !(this.summary?.id === record.id && this.historyBusy)
  }
  get historyBusy() {
    return this.active || this.stopping || this.busy || !!this.store.unsaved || this.failed
  }
  async remove(selection: Removal) {
    const allowed = () => selection.kind === 'clear' ? !this.historyBusy : this.canRemove(selection.record)
    if (!allowed()) return false
    const records = selection.kind === 'clear' ? selection.history.records : [selection.record]
    const locks = await Promise.all(records.map(({ id }) => ownRecord(id).catch(() => null)))
    try {
      if (locks.some((release) => !release) || !allowed()) return false
      const deleted = await removeRecords(selection)
      if (deleted) this.tab.postMessage('changed')
      await this.refresh()
      return deleted
    } finally {
      for (const release of locks) release?.()
    }
  }
  clear() {
    if (this.active || this.stopping || this.store.unsaved || this.failed) return
    this.summary = undefined
    this.rows.clear()
    this.changes++
    this.elapsed = 0
    this.startIssue = this.error = this.note = ''
    this.startRequest = ''
    this.startUrl = ''
    this.joinResponse = undefined
    this.store = new Queue()
    this.agent = undefined
    sessionStorage.removeItem('tyLast')
    this.setPhase('Ready')
  }
  async init() {
    this.configPending = true
    try {
      const last = sessionStorage.getItem('tyLast')
      // Local testing needs no service configuration. Only wait for a possible session restore.
      this.busy = !!last
      this.notify()
      this.config = await control<Config>('config', '')
      this.configPending = false
      if (!isSource(this.source)) this.source = 'en-US'
      if (!this.validPair) this.target = this.source === 'zh-CN' ? 'en-US' : 'zh-CN'
      await Promise.all([this.list(), this.refresh()])
      const run = this.history.find((r) => r.id === last)
      if (!run) return
      if (run.ended && !run.interrupted && !run.stop?.includes('pending')) {
        await this.restoreView(run.id)
        return
      }
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
      if (nav?.type !== 'reload' && !run.interrupted && run.stop !== 'pending' && !run.startUnconfirmed) return
      await this.restoreView(run.id)
      if (this.pendingStop && this.summary) {
        this.phase = 'Ready'
        this.stopFeedback()
        this.cleanup(this.summary)
        return
      }
      if ((this.pendingStop || run.startUnconfirmed) && await this.previous()) return
      if (nav?.type !== 'reload' && !run.interrupted) return
      if (this.summary) this.summary.interrupted = true
      this.phase = 'Interrupted'
      this.note = 'Interrupted. Continue when ready.'
      if (nav?.type === 'reload' && this.config.enabled) {
        const permission = await navigator.permissions
          .query({ name: 'microphone' as PermissionName })
          .catch(() => null)
        if (permission?.state === 'granted') {
          this.busy = false
          await this.begin('live', run.id)
        }
      }
    } catch (e) {
      this.error = safeError(e)
    } finally {
      this.configPending = false
      this.busy = false
      this.notify()
    }
  }
  async restoreView(id: string) {
    const { run, rows } = await readRun(id)
    if (!run) throw new Problem('Unable to load this record')
    this.mode = 'live'
    this.startIssue = this.error = this.note = ''
    this.metrics = {}
    this.agent = undefined
    this.summary = run
    this.startRequest = run.startRequest ?? ''
    this.startUrl = run.startUrl ?? ''
    this.joinResponse = run.joinResponse
    if (!run.ended || run.interrupted || run.stop === 'pending') {
      this.engine = run.engine ?? 'v2vt'
      this.source = run.source
      this.target = run.target ?? 'zh-CN'
    }
    this.rows = new Map(rows.map((row) => [row.key, row]))
    this.changes++
    this.phase = run.interrupted ? 'Interrupted' : 'Previous local record'
    this.elapsed = run.elapsed ?? ((run.ended ?? run.started) - run.started) / 1000
    this.notify()
  }
  private async previous() {
    const record = this.summary!
    // Reload while submitting must not re-submit a rejected or ambiguous start.
    const inFlight = !this.pendingStop && record.startUnconfirmed
    try {
      const r = await control('status', this.currentId, {}, startupBudget)
      if (this.summary !== record) return true
      this.updateRemote(r)
      if (inFlight && r.phase === 'running' && !r.requested) return false
      record.stop = terminal(r) ? r.phase : 'pending'
      this.stopFeedback(r)
    } catch {
      if (this.summary !== record) return true
      record.stop = 'pending'
      if (record.startUnconfirmed) this.startIssue = failedStart
      else this.note = 'Previous status unavailable'
    }
    record.ended ??= Date.now()
    if (this.startIssue || record.stop === 'pending') {
      record.interrupted = false
      this.phase = 'Ready'
    }
    await this.persist()
    await this.refresh()
    if (record.stop === 'pending') this.cleanup(record)
    return true
  }
  async checkConfig() {
    this.checked = 'Checking…'
    this.notify()
    try {
      this.config = await control<Config>('config', '')
      if (!this.config.configured || !this.config.provider) {
        this.checked = 'Not configured'
        return
      }
      const p = await control<{ http: number; reason: string }>('probe', randomId(), { engine: this.engine })
      this.checked =
        p.http === 200 && p.reason === 'LIST_AVAILABLE' ? 'Connection verified' : 'Check failed'
    } catch {
      this.checked = 'Check failed'
    } finally {
      this.notify()
    }
  }
  async checkSDK() {
    if (this.sdkCheck === 'Checking…' || this.active || this.stopping) return
    const rev = this.revision
    this.sdkCheck = 'Checking…'
    this.notify()
    try {
      const issue = webRtcProblem()
      if (issue) {
        this.log(issue)
        throw new Problem(issue)
      }
      const { RTC } = await sdkModules(this.engine)
      if (this.revision !== rev) return
      const client = createRtc(RTC)
      try {
        await client.leave()
      } finally {
        client.removeAllListeners()
      }
      if (this.revision !== rev) return
      this.metrics.sdk = RTC.VERSION
      this.sdkCheck = this.engine === 'stt' ? 'RTC loaded' : 'RTC and RTM loaded'
      if (this.error.startsWith('Loading SDKs · ') || this.error.startsWith('WebRTC ')) this.error = ''
    } catch (e) {
      if (this.revision !== rev) return
      this.sdkCheck = 'SDK check · ' + safeError(e)
    }
    this.notify()
  }
  private async screen() {
    if (this.wakeLock || !navigator.wakeLock || document.hidden) return
    try {
      const lock = await navigator.wakeLock.request('screen')
      if (!this.active) {
        await lock.release()
        return
      }
      this.wakeLock = lock
      lock.addEventListener('release', () => {
        if (this.wakeLock === lock) this.wakeLock = undefined
        this.notify()
      })
    } catch {}
  }
  async list() {
    try {
      this.devices = (await navigator.mediaDevices.enumerateDevices()).filter(
        (d) => d.kind === 'audioinput',
      )
    } catch {
      this.devices = []
    }
    this.notify()
  }
  private async persist() {
    const s = this.summary
    if (!s || this.mode !== 'live') return
    if (this.active) {
      s.elapsed = this.elapsed
      s.last = Date.now()
    }
    this.lastWrite = Date.now()
    try {
      await saveSummary(s)
      this.summaryError = undefined
    } catch {
      this.summaryError ??= performance.now()
    }
  }
  async retrySave() {
    await this.store.flush()
    if (this.summaryError !== undefined) await this.persist()
    if (this.unlock && !this.active && !this.stopping && !this.failed && !this.store.unsaved) {
      this.release()
      this.tab.postMessage('changed')
    }
    this.notify()
  }
  private notice(text: string) {
    if (!this.active) return
    // Stopping the session replaces the current link states with Closed / Logged out.
    if (text === missingCaptions && !this.firstNoCaptions && this.transport) {
      const { RTC, RTM, subscription, publication, bps, bytes, packets, messages, invalid, filtered } =
        this.transport.metrics
      this.firstNoCaptions = {
        time: Date.now(),
        source: this.source,
        target: this.target,
        stats: { RTC, RTM, subscription, publication, bps, bytes, packets, messages, invalid, filtered },
      }
    }
    this.note = text
    this.log(text)
    this.notify()
  }
  private syncConnection() {
    if (!this.active || this.mode !== 'live' || this.agent?.phase !== 'running') return
    const record = this.summary
    const link = this.transport
    if (!link || !record) return
    const { RTC, RTM } = link.metrics
    const state = connectionState(navigator.onLine, String(RTC), record.engine === 'stt' ? undefined : String(RTM))
    if (!state) return
    const cause = state === 'connected' ? undefined : state
    const message = cause ? connectionLabels[cause] : ''
    if (recordConnection(record, cause, Date.now())) void this.persist()
    if (this.connectionWarning === message) return
    this.connectionWarning = message
    this.lastSound = this.loudSince = 0
    this.note = ''
    this.log(message || 'Connection restored')
    this.notify()
  }
  private inputProblem() {
    const status = inputStatus(this.input.facts, performance.now())
    return ['Track ended', 'Input muted', 'No new samples'].includes(status) ||
      status.startsWith('Audio context ')
      ? status
      : ''
  }
  private streamProblem(link: Transport, now: number) {
    if (this.agent?.phase !== 'running') return ''
    return warning(now, {
      loudSince: this.loudSince,
      received: link.lastMessage,
      sent: link.lastSent,
      original: link.lastOriginal,
      translation: link.lastTranslation,
    })
  }
  private accept(id: string, event: Caption) {
    const record = this.summary
    if (!record || this.currentId !== id || (!this.active && !this.stopping)) return
    const segment = record.segment ?? 0
    if (segment) event = { ...event, key: id + '|' + event.key }
    const { row, action } = merge(record.id, this.rows.get(event.key), event)
    this.metrics[action] = Number(this.metrics[action] ?? 0) + 1
    if (action === 'stale' || action === 'duplicate') return
    row.firstAt ??= event.received
    row.segment = segment
    this.rows.set(event.key, row)
    this.changes++
    this.store.put(row)
    if (this.active && !this.connectionWarning && action !== 'conflict') {
      const problem = this.inputProblem()
      if (problem) {
        this.notice(problem)
        return
      }
      if (event.side === 'translation') this.phase = 'Translating'
      if (this.note !== missingTranslation || event.side === 'translation') this.note = ''
    }
    this.notify()
  }
  private get currentId() {
    return this.summary?.runId ?? this.summary?.id ?? ''
  }
  private updateRemote(r: Run) {
    this.agent = r
    if (r.joinResponse) {
      this.joinResponse = r.joinResponse
      if (this.summary) this.summary.joinResponse = r.joinResponse
    }
    if (r.startRequest) {
      this.startRequest = r.startRequest
      this.startUrl = r.startUrl ?? ''
      if (this.summary) this.summary.startRequest = r.startRequest
      if (this.summary) this.summary.startUrl = r.startUrl
    }
    if (this.summary) {
      if (terminal(r) || r.agentId || r.phase === 'running') delete this.summary.startUnconfirmed
      else if (r.phase === 'uncertain' || r.phase === 'submitting' || r.reason === 'NO_MATCH')
        this.summary.startUnconfirmed = true
    }
    if (r.startHttp !== undefined || r.startError || r.phase === 'rejected') {
      Object.assign(this.metrics, startupStats(r))
    }
    Object.assign(this.metrics, {
      remote: r.phase,
      agent: r.agentId ?? '—',
      response: r.lastHttp ?? '—',
      stopHttp: r.leaveHttp || '—',
      serverState: r.lastState ?? 'Unknown',
      stopProof: r.proof ?? 'Unconfirmed',
    })
    delete this.metrics.reason
    if (r.reason)
      this.metrics.reason = /^[a-zA-Z_0-9]{1,32}$/.test(r.reason) ? r.reason : 'REQUEST_FAILED'
    if (r.requested && r.confirmed) this.metrics.stopMs = r.confirmed - r.requested
  }
  private async openMic(mic: Microphone, device: string) {
    await mic.open(
      device,
      () => {
        if (mic === this.input && mic.facts.level > 0.003 && !this.metrics.firstSoundAt)
          this.metrics.firstSoundAt = Date.now()
      },
      () => {
        if (this.active && this.input === mic) {
          this.notice('Input ended · select a device')
          void this.list()
        }
      },
    )
  }
  async change(device: string) {
    if (this.switching || this.stopping) return
    if (!this.active) {
      this.device = device
      remember('device', device)
      this.notify()
      return
    }
    if (this.mode !== 'mic' && this.transport?.metrics.publication !== 'Published') return
    const rev = this.revision
    const next = (this.pending = new Microphone())
    this.switching = true
    try {
      await this.openMic(next, device)
      if (this.revision !== rev) return
      await this.transport?.replace(next.track!)
      if (this.revision !== rev) return
      this.input.close()
      this.input = next
      this.lastSound = this.loudSince = 0
      this.device = next.deviceId
      this.note = ''
      this.error = ''
      remember('device', device)
      this.metrics.switches = Number(this.metrics.switches ?? 0) + 1
    } catch (e) {
      if (this.revision === rev) this.error = 'Input switch · ' + safeError(e)
    } finally {
      if (next !== this.input) next.close()
      this.pending = undefined
      this.switching = false
      this.notify()
    }
  }
  private async renew() {
    if (this.renewing || !this.transport || !this.active || this.mode !== 'live' || !this.agent) return
    const rev = this.revision
    this.renewing = true
    try {
      const t = await control<Ticket>('renew', this.currentId, { epoch: this.summary?.epoch })
      if (this.revision !== rev) return
      await this.transport.renew(t)
      this.renewalAt = Date.now() + 12 * 60000
    } catch (e) {
      if (this.revision !== rev) return
      this.renewalAt = Date.now() + 15000
      this.notice(e instanceof Problem ? e.message : 'Token renewal failed')
      if (e instanceof Problem && /Session expired|Access denied|sign-in/.test(e.message))
        void this.stop(true)
    } finally {
      this.renewing = false
    }
  }
  async begin(mode: Mode, resume?: string) {
    if (this.configPending && mode !== 'mic') return
    if (this.active || this.busy || this.stopping || this.store.unsaved || this.switching || this.failed)
      return
    if ((mode === 'live' && !this.config.enabled) || (mode !== 'mic' && !this.config.configured)) return
    const prior = resume ? this.history.find((r) => r.id === resume) : undefined
    const engine = resume ? prior?.engine ?? 'v2vt' : this.engine
    if (mode !== 'mic' && ((!resume && !this.validPair) || (engine === 'stt' && !this.sttAvailable))) {
      this.error = 'This language pair is unavailable.'
      this.notify()
      return
    }
    if (mode !== 'mic') {
      const issue = webRtcProblem()
      if (issue) {
        this.error = issue
        this.log(issue)
        this.notify()
        return
      }
    }
    const rev = ++this.revision
    const current = () => rev === this.revision && this.active
    this.mode = mode
    if (prior) {
      this.engine = engine
      this.source = prior.source
      this.target = prior.target ?? 'zh-CN'
      this.checked = ''
    }
    this.sdkCheck = ''
    this.startIssue = this.note = this.error = ''
    this.startDeadline = 0
    this.active = true
    this.startTime = performance.now()
    this.elapsed = 0
    this.accumulated = 0
    this.metrics = {}
    this.firstNoCaptions = undefined
    this.agent = undefined
    this.startRequest = ''
    this.startUrl = ''
    this.joinResponse = undefined
    this.lastSound = this.loudSince = 0
    this.connectionWarning = ''
    this.heartbeatAt = 0
    this.failedAt = 0
    this.renewalAt = Infinity
    this.setPhase('Requesting microphone')
    this.watch = window.setInterval(() => void this.tick(), 400)
    const id = resume ?? randomId()
    let acquired = false
    const mic = this.input
    try {
      const opening = this.openMic(mic, this.device).catch(async (e) => {
        if (current() && this.device && ['NotFoundError', 'OverconstrainedError'].includes(e.name)) {
          this.device = ''
          remember('device', '')
          await this.openMic(mic, '')
        } else throw e
      })
      // Download while permission is pending. Capture failures immediately so a slow
      // permission prompt cannot leave a rejected promise unhandled.
      const loading =
        mode === 'mic'
          ? undefined
          : sdkModules(engine).then(
              (modules) => ({ modules, elapsed: Math.round(performance.now() - this.startTime) }),
              (error: unknown) => ({ error }),
            )
      void this.screen()
      await opening
      if (!current()) return
      this.device = mic.deviceId
      await this.list()
      if (!current()) return
      this.metrics.inputMs = Math.round(performance.now() - this.startTime)
      if (!loading) {
        this.setPhase('Testing microphone')
        return
      }
      this.setPhase('Loading SDKs')
      const sdk = await loading
      if (!current()) return
      if ('error' in sdk) {
        this.log(safeError(sdk.error))
        throw sdk.error
      }
      this.metrics.sdk = sdk.modules.RTC.VERSION
      this.metrics.sdkMs = sdk.elapsed
      let usingExisting = false
      let runId = id
      if (mode === 'live') {
        this.setPhase('Checking local storage')
        const unlock = await ownRecord(id)
        if (!current()) {
          unlock?.()
          return
        }
        if (!unlock) throw new Problem('Another tab is using this record')
        this.unlock = unlock
        let record: Summary
        if (resume) {
          this.setPhase('Checking previous task')
          const old = await readRun(resume)
          if (!old.run || old.run.stop === 'pending' || (old.run.ended && !old.run.interrupted))
            throw new Problem('Previous task not confirmed')
          record = old.run
          if ((record.engine ?? 'v2vt') !== engine) throw new Problem('Previous task not confirmed')
          if (record.createdRemote) {
            const previous = await control('status', record.runId || id)
            if (!current()) return
            if (previous.phase === 'running' && !previous.requested) {
              usingExisting = true
              runId = previous.id
            } else if (terminal(previous)) runId = randomId()
            else throw new Problem('Previous task not confirmed')
          } else runId = randomId()
          if (!current()) return
          this.rows = new Map(old.rows.map((x) => [x.key, x]))
          this.source = record.source
          this.target = record.target ?? 'zh-CN'
          this.accumulated = record.elapsed ?? 0
          this.elapsed = this.accumulated
          // A page restart is a session boundary, not evidence of a network fault.
          recordConnection(record, 'resume', record.last ?? record.started)
          if (!usingExisting) {
            record.segment = (record.segment ?? 0) + 1
            record.epoch = 1
            record.createdRemote = false
            delete record.startRequest
            delete record.startUrl
            delete record.joinResponse
          }
          record.runId = runId
          delete record.startUnconfirmed
          record.ended = undefined
          record.stop = undefined
          record.interrupted = undefined
        } else {
          record = {
            id,
            runId,
            engine,
            epoch: 1,
            started: Date.now(),
            source: this.source,
            target: this.target,
            gaps: [],
          }
          this.rows.clear()
        }
        this.changes++
        this.store = new Queue()
        this.summary = record
        acquired = true
        sessionStorage.setItem('tyLast', id)
        const saved = await saveSummary(record, !resume).catch(() => {
          throw new Problem('Storage is full or unavailable. Free space before starting.')
        })
        if (!saved) throw new Problem('Unable to load this record')
        if (!current()) return
        this.tab.postMessage('changed')
      }
      const vocabularyScope = this.vocabularyScope
      const vocabulary = mode === 'live' && !usingExisting && vocabularyScope
        ? activeVocabulary(await loadVocabulary(vocabularyScope).catch(() => {
            throw new Problem('Storage unavailable')
          }), engine)
        : undefined
      if (!current()) return
      this.setPhase('Preparing access')
      const prep = performance.now()
      const ticket = await control<Ticket>(
        usingExisting ? 'resume' : 'prepare',
        runId,
        usingExisting
          ? { engine, epoch: this.summary?.epoch, claim: randomId() }
          : { engine, source: this.source, target: this.target },
      )
      if (!current()) return
      if ((ticket.engine ?? 'v2vt') !== engine) throw new Problem('Previous task not confirmed')
      if (this.summary && mode === 'live') {
        this.summary.epoch = ticket.epoch
        if (usingExisting) {
          this.metrics.remote = 'running'
          await this.persist()
        }
      }
      if (!current()) return
      this.metrics.prepareMs = Math.round(performance.now() - prep)
      this.metrics.channel = ticket.channel
      this.metrics.uid = ticket.uid
      const link = (this.transport = new Transport(
        (e) => {
          if (mode === 'live') this.accept(runId, e)
        },
        (s) => {
          if (current()) this.setPhase(s)
        },
        () => void this.renew(),
        () => {
          if (current()) this.syncConnection()
        },
      ))
      await link.connect(ticket, mic.track!, sdk.modules, {run:runId, source:this.source, target:this.target})
      if (!current()) return
      if (mode === 'link') {
        this.setPhase(engine === 'stt' ? 'RTC check' : 'RTC and RTM check')
        return
      }
      const readyBy = performance.now() + 3000
      while (
        current() &&
        !mic.facts.ended &&
        performance.now() < readyBy &&
        (!mic.facts.frames || mic.facts.muted || mic.facts.context !== 'running')
      ) {
        await wait(50)
      }
      if (!current()) return
      if (!mic.facts.frames || mic.facts.muted || mic.facts.ended || mic.facts.context !== 'running')
        throw new Problem('Microphone is not ready')
      this.setPhase(usingExisting ? 'Recovering' : 'Starting translation')
      this.metrics.remote = 'Starting'
      this.summary!.createdRemote = true
      if (!usingExisting) this.summary!.startUnconfirmed = true
      await this.persist()
      if (!current()) return
      const before = performance.now()
      if (!usingExisting) this.startDeadline = before + startupBudget
      let result: Run
      try {
        result = await control(usingExisting ? 'status' : 'start', runId, {
          epoch: ticket.epoch,
          ...(vocabulary && {engine, vocabularyScope, vocabulary}),
        }, usingExisting ? undefined : remaining(this.startDeadline))
      } catch (e) {
        if (!current()) return
        if (!usingExisting && e instanceof Problem && e.http) {
          // The application rejected the request before forwarding it to a provider.
          this.summary!.createdRemote = false
          delete this.summary!.startUnconfirmed
          this.startIssue = [engine.toUpperCase(), 'Start failed', 'HTTP ' + e.http, e.message].join(' · ')
          Object.assign(this.metrics, {
            startHttp: e.http, startError: 'HTTP_' + e.http, startReason: e.message,
            remote: 'rejected', stopProof: 'No startup submitted',
          })
          await this.stop()
          return
        }
        if (!usingExisting) {
          const timeout = e instanceof DOMException && e.name === 'AbortError' ||
            e instanceof Problem && /HTTP (408|504)\b/.test(e.message)
          const code = timeout ? 'UPSTREAM_TIMEOUT' : 'NO_RESPONSE'
          Object.assign(this.metrics, {
            remote: 'uncertain', startError: code, startReason: startReason(code), stopProof: 'Unconfirmed',
          })
        }
        if ((!usingExisting && remaining(this.startDeadline) <= 1) ||
          (e instanceof Problem && !e.message.startsWith('Control '))) throw e
        result = await control('status', runId, {}, usingExisting ? undefined : remaining(this.startDeadline))
      }
      if (!current()) return
      this.updateRemote(result)
      this.metrics.startMs = Math.round(performance.now() - before)
      if (result.phase !== 'running') {
        this.startIssue = isStartTimeout(result.startError)
          ? timedOutStart : startFailure(result, !!vocabulary)
        await this.stop()
        return
      }
      this.startDeadline = 0
      await this.persist()
      if (!current()) return
      this.syncConnection()
      this.setPhase(link.lastTranslation ? 'Translating' : 'Listening')
      this.renewalAt = Date.now() + 12 * 60000
      this.metrics.readyMs = Math.round(performance.now() - this.startTime)
    } catch (e) {
      if (current()) {
        if (this.startDeadline)
          this.startIssue = isStartTimeout(this.metrics.startError) ? timedOutStart : failedStart
        else if (mode === 'live' && !resume) this.startIssue = this.phase + ' · ' + safeError(e)
        else this.error = this.phase + ' · ' + safeError(e)
        this.log(this.startIssue || this.error)
        if (!acquired && mode === 'live') this.mode = 'mic'
        await this.stop(!!resume && !this.startDeadline)
      }
    }
  }
  private async tick() {
    const now = performance.now()
    this.elapsed = this.accumulated + (now - this.startTime) / 1000
    const f = this.input.facts
    // Time spent waiting for access or connecting cannot be a caption outage.
    if (now - this.lastSound > 1800) this.loudSince = 0
    this.syncConnection()
    if (!this.connectionWarning && this.agent?.phase === 'running' && inputStatus(f, now) === 'Sound detected') {
      this.loudSince ||= now
      this.lastSound = now
    }
    const problem = this.inputProblem()
    if (f.frames && problem) this.notice(problem)
    this.notify()
    if (
      this.store.overLimit() ||
      (this.summaryError !== undefined && now - this.summaryError >= 600000)
    ) {
      this.error = 'Stopped to protect unsaved captions'
      void this.stop()
      return
    }
    const link = this.transport
    if (!link) return
    link.sample()
    if (this.mode !== 'live' || !this.summary) return
    if (Date.now() - this.lastWrite > 4000) void this.persist()
    if (Date.now() >= this.renewalAt) void this.renew()
    if (problem) {
      this.failedAt ||= now
      if (!f.frames) this.notice(problem)
      if (now - this.failedAt > 15000 && this.agent) {
        void this.stop(true)
        return
      }
    } else {
      this.failedAt = 0
      const issue = this.streamProblem(link, now)
      if (issue) this.notice(issue)
      else if (!this.loudSince && [missingCaptions, missingTranslation, stalledUpload].includes(this.note)) {
        this.note = ''
        this.notify()
      } else if (f.frames && !f.nonzero && now - this.startTime >= 8000)
        this.note = 'No input samples. Check the microphone.'
      else if (f.nonzero && this.note === 'No input samples. Check the microphone.') this.note = ''
    }
    if (this.agent?.phase === 'running' && now - this.heartbeatAt >= 10000 && !this.processing) {
      const rev = this.revision
      this.processing = true
      this.heartbeatAt = now
      try {
        const r = await control('heartbeat', this.currentId, { epoch: this.summary.epoch })
        if (rev === this.revision && this.active) {
          this.updateRemote(r)
          if (r.phase !== 'running') {
            this.note = 'Remote task no longer active'
            void this.stop(true)
          }
        }
      } catch (e) {
        if (rev === this.revision) {
          this.notice(e instanceof Problem ? e.message : 'Control connection lost')
          if (e instanceof Problem && /Another tab|Access denied|sign-in/.test(e.message)) void this.stop(true)
        }
      } finally {
        this.processing = false
      }
    }
  }
  private async finish(id: string, epoch = 1, deadline?: number) {
    const until = deadline ?? performance.now() + 30000
    try {
      // Keep the stop request alive even if the foreground budget expires.
      // Late responses cannot write to a subsequent session.
      let r = await within(control('stop', id, { epoch }), remaining(until), 'Stop')
      this.updateRemote(r)
      if (!deadline && this.pendingStart) return 'pending'
      while (!terminal(r) && performance.now() < until) {
        if (remaining(until) <= 1200) break
        await wait(1200)
        r = await control('status', id, {}, Math.min(18000, remaining(until)))
        this.updateRemote(r)
      }
      return terminal(r) ? r.phase : 'pending'
    } catch {
      return 'pending'
    }
  }
  private stopFeedback(r?: Run) {
    this.note = ''
    if (this.pendingStart && (this.startIssue || r?.startError || this.metrics.startError))
      this.startIssue ||= isStartTimeout(r?.startError) || isStartTimeout(this.metrics.startError)
        ? timedOutStart : failedStart
    else if (this.pendingStop) this.note = 'Stop requested. Cleanup continues in background.'
    else if (r?.phase === 'rejected') this.startIssue = startFailure(r, false)
    else this.note = 'Stop confirmed'
  }
  private cleanup(record: Summary) {
    const id = record.runId ?? record.id
    const epoch = record.epoch ?? 1
    if (this.cleaning.has(id)) return
    this.cleaning.add(id)
    // The Worker resolves the exact Agent ID, sends leave and keeps supervising.
    // A delayed reply must never update a newer session or recreate cleared history.
    void (async () => {
      const r = await control('stop', id, { epoch })
      const { run } = await readRun(record.id)
      if (!run || (run.runId ?? run.id) !== id || (run.epoch ?? 1) !== epoch) return
      run.stop = terminal(r) ? r.phase : 'pending'
      if (r.joinResponse) run.joinResponse = r.joinResponse
      if (r.startRequest) {
        run.startRequest = r.startRequest
        run.startUrl = r.startUrl
      }
      if (terminal(r)) {
        delete run.startUnconfirmed
        run.interrupted = false
        run.ended ??= Date.now()
      }
      await saveSummary(run)
      if (this.summary?.id === run.id && this.currentId === id && !this.active && !this.stopping) {
        this.summary = run
        if (this.engine === (run.engine ?? 'v2vt')) this.updateRemote(r)
        if (terminal(r) && this.note === 'Stop requested. Cleanup continues in background.') this.note = ''
      }
      this.tab.postMessage('changed')
      await this.refresh()
    })().catch(() => {
      // Persisted Worker alarms continue cleanup when this client cannot reach it.
    }).finally(() => this.cleaning.delete(id))
  }
  async retryStop() {
    if (!this.summary || this.active || this.stopping || this.busy) return
    this.stopping = true
    this.notify()
    this.mode = 'live'
    const unlock = await ownRecord(this.summary.id)
    if (!unlock) {
      this.stopping = false
      this.error = 'Another tab is using this record'
      this.notify()
      return
    }
    try {
      this.error = ''
      const deadline = this.pendingStart || !this.agent ? performance.now() + startupBudget : undefined
      this.summary.stop = await this.finish(this.currentId, this.summary.epoch, deadline)
      this.stopFeedback(this.agent)
      if (!this.pendingStop) {
        this.summary.ended ??= Date.now()
        this.summary.interrupted = false
      }
      if (this.startIssue || this.pendingStop) this.phase = 'Ready'
      await this.persist()
    } finally {
      this.stopping = false
      unlock()
      if (this.pendingStop && this.summary) this.cleanup(this.summary)
      await this.refresh()
    }
  }
  async stop(interrupt = false) {
    if (!this.active || this.stopping) return
    this.revision++
    this.stopping = true
    this.active = false
    clearInterval(this.watch)
    this.elapsed = this.accumulated + (performance.now() - this.startTime) / 1000
    const f = this.input.facts
    this.metrics.samplesObserved = f.nonzero
    this.metrics.windows = f.frames
    this.metrics.peak = f.peak.toFixed(4)
    this.metrics.sampleRate = f.rate
    this.input.close()
    this.pending?.close()
    void this.wakeLock?.release().catch(() => {})
    this.wakeLock = undefined
    this.note = this.connectionWarning = ''
    this.setPhase('Microphone off · closing')
    const link = this.transport,
      summary = this.mode === 'live' && this.unlock ? this.summary : undefined
    const known = this.agent && terminal(this.agent) ? this.agent.phase : undefined
    const shouldStop = summary && summary.createdRemote && this.metrics.remote !== undefined && !known
    const deadline = this.startDeadline || undefined
    const drain = shouldStop && !deadline
    // Allow the STT bot to flush the last utterance while the RTC receiver is still joined.
    const remote = shouldStop && deadline
      ? Promise.resolve('pending')
      : shouldStop
      ? (drain && summary.engine === 'stt' && link ? wait(1200) : Promise.resolve()).then(() =>
          this.finish(summary.runId ?? summary.id, summary.epoch, deadline))
      : Promise.resolve(known ?? 'Not started')
    if (summary) {
      summary.ended = Date.now()
      summary.elapsed = this.elapsed
      summary.interrupted = interrupt
      summary.stop = shouldStop ? 'pending' : known ?? 'Not started'
      // Do not classify deliberate leave/logout events as a new outage.
      if (!interrupt) recordConnection(summary, undefined, summary.ended)
      void this.persist()
    }
    if (link) {
      void link.unpublish().catch(() => {})
      if (drain) await wait(1800)
      await within(link.close(), deadline ? Math.min(4500, remaining(deadline)) : 4500, 'Closing SDKs').catch((e) => {
        if (!deadline) this.error = safeError(e)
      })
      Object.assign(this.metrics, link.metrics)
      this.transport = undefined
    }
    const outcome = await remote
    if (summary) {
      summary.stop = outcome
      await this.persist()
      await this.store.flush()
    }
    if (!summary && this.mode === 'mic') this.elapsed = this.summary?.elapsed ?? 0
    if (outcome === 'pending') this.stopFeedback()
    this.startDeadline = 0
    // Keep other tabs from deleting the record while a failed final write is retried.
    if (!this.failed && !this.store.unsaved) this.release()
    this.stopping = false
    this.setPhase(
      this.startIssue || outcome === 'pending' ? 'Ready' : this.interrupted ? 'Interrupted' : 'Microphone off',
    )
    if (outcome === 'pending' && summary) this.cleanup(summary)
    this.tab.postMessage('changed')
    await this.refresh()
  }
}
