import { emptyInput, measure } from './core.ts'
type AudioFrame = {
  numberOfFrames: number
  copyTo(out: Float32Array, options: { planeIndex: number; format: string }): void
  close(): void
}
type FrameProcessor = new (options: { track: MediaStreamTrack }) => {
  readable: ReadableStream<AudioFrame>
}

export class Microphone {
  private timer?: number
  private analyser?: AnalyserNode
  private source?: MediaStreamAudioSourceNode
  private stream?: MediaStream
  private reader?: ReadableStreamDefaultReader<AudioFrame>
  private audio?: AudioContext
  facts = emptyInput()
  lastAccess = 'Unknown'
  private generation = 0
  get track() {
    return this.stream?.getAudioTracks()[0]
  }
  get deviceId() {
    return this.track?.getSettings().deviceId || ''
  }
  async open(device: string, changed: () => void, ended: () => void) {
    this.close()
    this.lastAccess = 'Unknown'
    const generation = this.generation
    const ctx = (this.audio = new AudioContext())
    void ctx.resume().catch(() => {})
    try {
      const stream = await navigator.mediaDevices
        .getUserMedia({
          audio: device ? { deviceId: { exact: device } } : true,
          video: false,
        })
        .catch((error) => {
          if (generation === this.generation && error?.name === 'NotAllowedError') this.lastAccess = 'Denied'
          throw error
        })
      if (generation !== this.generation) {
        stream.getTracks().forEach((t) => t.stop())
        throw new DOMException('Cancelled', 'AbortError')
      }
      this.lastAccess = 'Granted'
      this.stream = stream
      const track = stream.getAudioTracks()[0]
      void ctx.resume().catch(() => {})
      const analyser = (this.analyser = ctx.createAnalyser())
      analyser.fftSize = 2048
      this.source = ctx.createMediaStreamSource(stream)
      this.source.connect(analyser)
      const data = new Float32Array(analyser.fftSize)
      this.facts = {
        ...emptyInput(),
        device: track.label || 'Route unavailable',
        rate: track.getSettings().sampleRate || ctx.sampleRate,
        lastFrame: performance.now(),
      }
      track.onended = () => {
        this.facts.ended = true
        ended()
      }
      track.onmute = track.onunmute = () => {
        this.facts.muted = track.muted
        changed()
      }
      // A restored tab may have a suspended audio context even with live capture.
      // Chromium exposes actual audio frames independently of playback policy.
      const Processor = (window as unknown as { MediaStreamTrackProcessor?: FrameProcessor })
        .MediaStreamTrackProcessor
      if (Processor) {
        try {
          const reader = (this.reader = new Processor({ track }).readable.getReader())
          void this.readFrames(reader, generation, changed, ended)
        } catch {
          this.reader = undefined
        }
      }
      let previous = -1
      const sample = () => {
        const f = this.facts
        f.context = this.reader ? 'running' : ctx.state
        f.muted = track.muted
        f.ended = track.readyState === 'ended'
        if (!this.reader && !f.ended && ctx.state === 'running' && ctx.currentTime > previous) {
          previous = ctx.currentTime
          analyser.getFloatTimeDomainData(data)
          const m = measure(data)
          f.frames++
          f.level = m.level
          f.peak = Math.max(m.peak, f.peak)
          f.nonzero += m.nonzero
          f.lastFrame = performance.now()
        }
        changed()
      }
      sample()
      this.timer = window.setInterval(sample, 100)
    } catch (e) {
      if (generation === this.generation) this.close()
      throw e
    }
  }
  private async readFrames(
    reader: ReadableStreamDefaultReader<AudioFrame>,
    gen: number,
    changed: () => void,
    ended: () => void,
  ) {
    let buffer = new Float32Array()
    try {
      while (gen === this.generation) {
        const { done, value } = await reader.read()
        if (done) {
          if (gen === this.generation && this.track?.readyState === 'ended') {
            this.facts.ended = true
            ended()
          }
          return
        }
        try {
          if (gen !== this.generation) return
          if (buffer.length !== value.numberOfFrames) buffer = new Float32Array(value.numberOfFrames)
          value.copyTo(buffer, { planeIndex: 0, format: 'f32-planar' })
          const m = measure(buffer),
            f = this.facts
          f.context = 'running'
          f.frames++
          f.level = m.level
          f.peak = Math.max(f.peak, m.peak)
          f.nonzero += m.nonzero
          f.lastFrame = performance.now()
          changed()
        } finally {
          value.close()
        }
      }
    } catch {
      /* Fall back to Web Audio for unsupported frame formats. */
    } finally {
      if (reader === this.reader) this.reader = undefined
      void reader.cancel().catch(() => {})
    }
  }
  async wake() {
    if (this.audio && this.audio.state !== 'running') await this.audio.resume()
  }
  close() {
    this.generation++
    clearInterval(this.timer)
    void this.reader?.cancel().catch(() => {})
    this.reader = undefined
    this.stream?.getTracks().forEach((t) => {
      t.onended = t.onmute = t.onunmute = null
      t.stop()
    })
    this.source?.disconnect()
    this.analyser?.disconnect()
    void this.audio?.close().catch(() => {})
    this.stream = this.audio = this.source = this.analyser = undefined
    this.facts = emptyInput()
  }
}
