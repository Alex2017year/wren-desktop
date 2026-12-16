import { describe, expect, it, vi } from 'vitest'
import { isLoopbackUrl, sttReady, transcribe } from '../src/main/voice/stt'

const audio = new Uint8Array([1, 2, 3, 4])

describe('speech to text', () => {
  it('knows which addresses are on this machine', () => {
    expect(isLoopbackUrl('http://127.0.0.1:8178/v1')).toBe(true)
    expect(isLoopbackUrl('http://localhost:9000')).toBe(true)
    expect(isLoopbackUrl('http://[::1]:8178')).toBe(true)
    expect(isLoopbackUrl('http://127.0.0.1.example.com/v1')).toBe(false)
    expect(isLoopbackUrl('http://user:pw@127.0.0.1/')).toBe(false)
    expect(isLoopbackUrl('file:///tmp/x')).toBe(false)
  })

  it('refuses to send local audio off the machine', async () => {
    const fetchImpl = vi.fn()
    await expect(
      transcribe({ audio, mimeType: 'audio/webm', settings: { engine: 'local', baseURL: 'https://api.openai.com/v1', model: 'whisper-1', language: 'zh' }, fetchImpl })
    ).rejects.toThrow(/127\.0\.0\.1/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('posts multipart to the local server with no key and no redirects', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ text: ' 往下滚 ' }), { status: 200 }))
    const text = await transcribe({
      audio,
      mimeType: 'audio/webm;codecs=opus',
      settings: { engine: 'local', baseURL: 'http://127.0.0.1:8178/v1/', model: 'whisper-1', language: 'zh' },
      apiKey: 'should-not-be-sent',
      fetchImpl: fetchImpl as unknown as typeof fetch
    })
    expect(text).toBe('往下滚')
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('http://127.0.0.1:8178/v1/audio/transcriptions')
    expect(init.redirect).toBe('error')
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined()
    const form = init.body as FormData
    expect(form.get('model')).toBe('whisper-1')
    expect(form.get('language')).toBe('zh')
    expect((form.get('file') as File).name).toBe('speech.webm')
  })

  it('sends the key to the cloud engine and explains failures', async () => {
    const fetchImpl = vi.fn(async () => new Response('bad key', { status: 401 }))
    await expect(
      transcribe({ audio, mimeType: 'audio/mp4', settings: { engine: 'openai', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini-transcribe', language: '' }, apiKey: 'k', fetchImpl: fetchImpl as unknown as typeof fetch })
    ).rejects.toThrow(/401.*API Key/)
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1]
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer k')
    expect(sttReady({ engine: 'openai', baseURL: 'https://api.openai.com/v1' }, null)).toBe(false)
    expect(sttReady({ engine: 'local', baseURL: 'http://127.0.0.1:8178/v1' })).toBe(true)
  })
})
