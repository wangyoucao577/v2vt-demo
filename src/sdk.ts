import rtcAsset from 'agora-rtc-sdk-ng?url'
import rtmAsset from 'agora-rtm-sdk?url'
import { Problem } from './api.ts'

type RTC = typeof import('agora-rtc-sdk-ng').default
type RTM = typeof import('agora-rtm-sdk').default
export type Modules = { RTC: RTC; RTM?: RTM['RTM'] }
const vendor = window as Window & { AgoraRTC?: RTC; AgoraRTM?: RTM }

// The RTC SDK constructs a peer while evaluating the script, before its own
// compatibility check. Probe the same operation without an offer, ICE or media.
export function webRtcProblem() {
  try {
    const Peer =
      window.RTCPeerConnection ??
      (window as Window & { webkitRTCPeerConnection?: typeof RTCPeerConnection }).webkitRTCPeerConnection
    if (typeof Peer !== 'function')
      return 'WebRTC is unavailable (RTCPeerConnection). Try a Chrome Guest window or check browser policies.'
    new Peer().close()
    return ''
  } catch {
    return 'WebRTC could not create a connection. Check browser privacy settings and extensions.'
  }
}

// Keep only known categories and source coordinates. SDK messages, stacks and URLs can contain IDs.
function failure(stage: string, error: unknown, position = '') {
  const kind =
    error instanceof Error &&
    /^(?:TypeError|ReferenceError|SyntaxError|RangeError|EvalError|SecurityError|NotSupportedError|QuotaExceededError|InvalidStateError)$/.test(
      error.name,
    )
      ? error.name
      : 'Initialization failed'
  return new Problem([stage, kind + position, 'Reload the page or update your browser.'].join(' · '))
}

function script(name: 'RTC' | 'RTM', path: string) {
  const url = new URL(path, location.origin)
  if (url.origin !== location.origin) throw new Problem('SDK compatibility check failed')
  return new Promise<boolean>((resolve, reject) => {
    const tag = document.createElement('script')
    tag.src = url.href
    function cleanup() {
      clearTimeout(timer)
      window.removeEventListener('error', onError)
      tag.remove()
    }
    function onError(event: ErrorEvent) {
      if (event.filename !== url.href) return
      cleanup()
      reject(failure(name + ' SDK execution', event.error, ' (' + event.lineno + ':' + event.colno + ')'))
    }
    const timer = window.setTimeout(() => {
      cleanup()
      reject(new Problem(name + ' SDK timed out'))
    }, 15000)
    window.addEventListener('error', onError)
    tag.onload = () => {
      cleanup()
      resolve(true)
    }
    tag.onerror = () => {
      cleanup()
      resolve(false)
    }
    document.head.appendChild(tag)
  })
}

async function download(name: 'RTC' | 'RTM', path: string) {
  if (await script(name, path)) return
  if (!navigator.onLine) throw new Problem('Network offline')
  await new Promise((resolve) => setTimeout(resolve, 300))
  if (!(await script(name, path)))
    throw new Problem(name + ' SDK download failed. Check your network and reload the page.')
}

function setup<T>(stage: string, run: () => T) {
  try {
    return run()
  } catch (error) {
    throw failure(stage, error)
  }
}

// Fetch in parallel, but RTM must see the initialized RTC global when it executes.
let rtcReady: Promise<RTC> | undefined
let ready: Promise<Modules> | undefined

async function loadRtc() {
  await download('RTC', rtcAsset)
  const RTC = vendor.AgoraRTC
  if (!RTC?.createClient) throw new Problem('RTC SDK export missing')
  setup('RTC log level', () => RTC.setLogLevel(4))
  setup('RTC log upload', () => RTC.disableLogUpload())
  if (!setup('RTC browser check', () => RTC.checkSystemRequirements()))
    throw new Problem('SDK compatibility check failed')
  return RTC
}
function rtcModule() {
  return (rtcReady ??= loadRtc().catch((error) => {
    rtcReady = undefined
    throw error
  }))
}

async function load(): Promise<Modules> {
  const preload = document.createElement('link')
  preload.rel = 'preload'
  preload.as = 'script'
  preload.href = rtmAsset
  if (!rtcReady && new URL(preload.href).origin === location.origin)
    document.head.appendChild(preload)
  try {
    const RTC = await rtcModule()
    await download('RTM', rtmAsset)
    const RTM = vendor.AgoraRTM?.RTM
    if (typeof RTM !== 'function') throw new Problem('RTM SDK export missing')
    return { RTC, RTM }
  } finally {
    preload.remove()
  }
}

export async function sdkModules(engine: 'v2vt' | 'stt' = 'v2vt'): Promise<Modules> {
  if (engine === 'stt') {
    if (typeof DecompressionStream !== 'function') throw new Problem('This browser cannot decode STT captions.')
    return { RTC: await rtcModule() }
  }
  return (ready ??= load().catch((error) => {
    ready = undefined
    throw error
  }))
}
