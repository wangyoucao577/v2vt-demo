declare module 'agora-token' {
  export const RtcTokenBuilder: {
    buildTokenWithUid(a: string, c: string, n: string, u: number, r: number, t: number, p: number): string
  }
  export const RtcRole: { PUBLISHER: number }
  export const RtmTokenBuilder: { buildToken(a: string, c: string, u: string, t: number): string }
  export const ConvoAITokenBuilder: {
    buildToken(a: string, c: string, n: string, u: string, t: number, p: number): string
  }
}
