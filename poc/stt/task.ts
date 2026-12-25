// Offline protocol model. There is no HTTP client or credential path in this PoC.
export type State = 'IDLE' | 'STARTING' | 'RUNNING' | 'RECOVERING' | 'STOPPING' | 'STOPPED' | 'FAILED'
type Observation = { agent_id: string; status: State }
export type Spec = { channel: string; uid: number; bot: number; source: string; target: string }
export function joinBody(spec: Spec) {
  const { source, target, channel, uid, bot } = spec
  if (source !== 'en-US' || target !== 'zh-CN' || uid === bot || !channel)
    throw Error('Unsupported scope')
  return {
    name: channel,
    languages: [source],
    maxIdleTime: 30,
    rtcConfig: {
      channelName: channel,
      pubBotUid: String(bot),
      subscribeAudioUids: [String(uid)],
      enableJsonProtocol: true,
    },
    translateConfig: { languages: [{ source, target: [target] }] },
  }
}
export type Service = {
  join(body: ReturnType<typeof joinBody>): Promise<Observation>
  // A complete channel-scoped snapshot across all pages and states, or an error.
  list(channel: string, state: State): Promise<Observation[]>
  leave(id: string): Promise<void>
  query(id: string): Promise<Observation>
}

const states: State[] = ['IDLE', 'STARTING', 'RUNNING', 'RECOVERING', 'STOPPING', 'STOPPED', 'FAILED']

export class Trial {
  private service: Service
  private body: ReturnType<typeof joinBody>
  private submission?: Promise<void>
  private cleanup?: Promise<boolean>
  private id?: string
  phase: 'ready' | 'starting' | 'running' | 'unconfirmed' | 'stopped' = 'ready'

  constructor(spec: Spec, service: Service) {
    this.service = service
    this.body = joinBody(spec)
  }
  start() {
    return (this.submission ??= this.submit())
  }
  private async submit() {
    this.phase = 'starting'
    try {
      const task = await this.service.join(this.body)
      this.id = task.agent_id
      this.phase = this.id && task.status === 'RUNNING' ? 'running' : 'unconfirmed'
    } catch {
      this.phase = 'unconfirmed'
    }
  }
  stop() {
    if (!this.submission) return Promise.resolve(false)
    if (this.phase === 'stopped') return Promise.resolve(true)
    return (this.cleanup ??= this.reconcile().finally(() => {
      this.cleanup = undefined
    }))
  }
  private async reconcile() {
    await this.submission
    this.phase = 'unconfirmed'
    try {
      if (!this.id) {
        const candidates = new Set<string>()
        for (const state of states) {
          const page = await this.service.list(this.body.rtcConfig.channelName, state)
          for (const task of page) {
            if (!task.agent_id || state !== task.status) return false
            candidates.add(task.agent_id)
          }
        }
        if (candidates.size !== 1) return false
        this.id = [...candidates][0]
      }
      const id = this.id
      let task = await this.service.query(id)
      if (task.agent_id !== id) return false
      if (['IDLE', 'STARTING', 'RUNNING', 'RECOVERING'].includes(task.status)) {
        await this.service.leave(id)
        task = await this.service.query(id)
      }
      if (task.agent_id !== id || task.status !== 'STOPPED') return false
      this.phase = 'stopped'
      return true
    } catch {
      return false
    }
  }
}
