import { validDirection } from '../src/languages.ts'
export type Spec = { channel: string; uid: number; bot: number; source: string; target: string }
export function joinBody(spec: Spec) {
  const { source, target, channel, uid, bot } = spec
  if (!validDirection(source, target) || uid === bot || !channel) throw Error('Unsupported scope')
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
