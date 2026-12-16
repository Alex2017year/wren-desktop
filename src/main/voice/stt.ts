// Speech to text for the voice bar.
//  - 'openai': any OpenAI-compatible POST {baseURL}/audio/transcriptions (OpenAI, Groq, a gateway).
//  - 'local': a Whisper server on this Mac (e.g. whisper.cpp's whisper-server). Audio goes only to a
//    literal loopback address, redirects are refused and no key is sent, so the voice stays on the Mac.
//    (Same rule as Freefall's "voice stays on your Mac" mode.)

import type { VoiceSettings } from '@shared/types'

export const DEFAULT_LOCAL_WHISPER = 'http://127.0.0.1:8178/v1'

export interface SttRequest {
  audio: Uint8Array
  mimeType: string
  settings: Pick<VoiceSettings, 'engine' | 'baseURL' | 'model' | 'language'>
  apiKey?: string | null
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

/** True for http(s)://127.0.0.1, ::1 or localhost URLs. */
export function isLoopbackUrl(raw: string): boolean {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  const h = u.hostname.replace(/^\[|\]$/g, '')
  return h === '127.0.0.1' || h === '::1' || h === 'localhost'
}

function extFor(mime: string): string {
  if (mime.includes('webm')) return 'webm'
  if (mime.includes('ogg')) return 'ogg'
  if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac')) return 'm4a'
  if (mime.includes('wav')) return 'wav'
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3'
  return 'webm'
}

/** Whether speech-to-text can run with these settings (a key for the cloud engine). */
export function sttReady(s: Pick<VoiceSettings, 'engine' | 'baseURL'>, apiKey?: string | null): boolean {
  if (s.engine === 'local') return isLoopbackUrl(s.baseURL || DEFAULT_LOCAL_WHISPER)
  return !!apiKey && !!s.baseURL
}

export async function transcribe(req: SttRequest): Promise<string> {
  const { settings: s } = req
  const local = s.engine === 'local'
  const base = (s.baseURL || (local ? DEFAULT_LOCAL_WHISPER : 'https://api.openai.com/v1')).replace(/\/+$/, '')
  if (local && !isLoopbackUrl(base)) throw new Error('本机语音识别只连 127.0.0.1 / localhost，请检查设置里的地址。')
  if (!local && !req.apiKey) throw new Error('还没有填语音识别的 API Key。打开设置 > 语音操控填好后再试。')
  if (!req.audio.length) throw new Error('没有录到声音。')

  const form = new FormData()
  const type = req.mimeType || 'audio/webm'
  form.append('file', new Blob([req.audio as Uint8Array<ArrayBuffer>], { type }), `speech.${extFor(type)}`)
  form.append('model', s.model || (local ? 'whisper-1' : 'gpt-4o-mini-transcribe'))
  if (s.language) form.append('language', s.language)
  form.append('response_format', 'json')

  const headers: Record<string, string> = {}
  if (!local && req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`
  const res = await (req.fetchImpl ?? fetch)(`${base}/audio/transcriptions`, {
    method: 'POST',
    body: form,
    headers,
    signal: req.signal,
    // A redirect could carry the audio somewhere else.
    redirect: local ? 'error' : 'follow'
  })
  const body = await res.text()
  if (!res.ok) {
    const hint = res.status === 401 ? '（API Key 不对）' : res.status === 404 ? '（地址或模型不对）' : ''
    throw new Error(`语音识别失败 ${res.status}${hint}：${body.slice(0, 200)}`)
  }
  try {
    const j = JSON.parse(body) as { text?: unknown }
    return typeof j.text === 'string' ? j.text.trim() : ''
  } catch {
    return body.trim()
  }
}
