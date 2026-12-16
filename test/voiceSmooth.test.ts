import { describe, expect, it, vi } from 'vitest'
import type { Conversation, Part, Settings, ToolResultContent } from '../src/shared/types'

vi.mock('electron', () => ({}))
const { effectiveEngine, sttReady, transcribe } = await import('../src/main/voice/stt')
const { encodeWav } = await import('../src/shared/wav')
const { voiceApprovalStillValid, VOICE_APPROVAL_MS, takeoverDistance } = await import('../src/main/computer/voicePolicy')
const { deepseekEffortFor } = await import('../src/main/agent/models')
const { AgentRunner } = await import('../src/main/agent/runner')
type Provider = import('../src/main/agent/providers/types').Provider

const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4])

describe('DeepSeek speech to text', () => {
  it('posts the WAV to /v1/tools/asr with the key and no model field', async () => {
    const fetchImpl = vi.fn(async (_u: string, _i: RequestInit) => new Response(JSON.stringify({ request_id: 'r', text: ' 打开 Safari ', duration_ms: 900 }), { status: 200 }))
    const text = await transcribe({
      audio: wav,
      mimeType: 'audio/wav',
      settings: { engine: 'deepseek', baseURL: 'https://api.deepseek.com', model: '', language: 'zh' },
      apiKey: 'dk',
      fetchImpl: fetchImpl as unknown as typeof fetch
    })
    expect(text).toBe('打开 Safari')
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://api.deepseek.com/v1/tools/asr')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer dk')
    const form = init.body as FormData
    expect((form.get('file') as File).name).toBe('speech.wav')
    expect(form.get('model')).toBeNull()
  })

  it('accepts a base URL that already ends in /v1, and defaults when empty', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"text":"x"}', { status: 200 }))
    const f = fetchImpl as unknown as typeof fetch
    await transcribe({ audio: wav, mimeType: 'audio/wav', settings: { engine: 'deepseek', baseURL: 'https://api.deepseek.com/v1/', model: '', language: '' }, apiKey: 'k', fetchImpl: f })
    await transcribe({ audio: wav, mimeType: 'audio/wav', settings: { engine: 'deepseek', baseURL: '', model: '', language: '' }, apiKey: 'k', fetchImpl: f })
    const urls = (fetchImpl.mock.calls as unknown as Array<[string]>).map((c) => c[0])
    expect(urls).toEqual(['https://api.deepseek.com/v1/tools/asr', 'https://api.deepseek.com/v1/tools/asr'])
  })

  it('refuses formats DeepSeek cannot read, before uploading', async () => {
    const fetchImpl = vi.fn()
    await expect(
      transcribe({ audio: wav, mimeType: 'audio/webm;codecs=opus', settings: { engine: 'deepseek', baseURL: '', model: '', language: '' }, apiKey: 'k', fetchImpl })
    ).rejects.toThrow(/WAV/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('treats an OpenAI engine pointed at api.deepseek.com as DeepSeek', async () => {
    expect(effectiveEngine({ engine: 'openai', baseURL: 'https://api.deepseek.com' })).toBe('deepseek')
    expect(effectiveEngine({ engine: 'openai', baseURL: 'https://api.openai.com/v1' })).toBe('openai')
    expect(effectiveEngine({ engine: 'local', baseURL: 'http://127.0.0.1:8178/v1' })).toBe('local')
    expect(sttReady({ engine: 'openai', baseURL: 'https://api.deepseek.com' }, 'k')).toBe(true)
    const fetchImpl = vi.fn(async (_u: string, _i: RequestInit) => new Response('{"text":"往下滚"}', { status: 200 }))
    await transcribe({ audio: wav, mimeType: 'audio/wav', settings: { engine: 'openai', baseURL: 'https://api.deepseek.com', model: 'gpt-4o-mini-transcribe', language: 'zh' }, apiKey: 'k', fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.deepseek.com/v1/tools/asr')
  })

  it('is ready only with a key', () => {
    expect(sttReady({ engine: 'deepseek', baseURL: '' }, 'k')).toBe(true)
    expect(sttReady({ engine: 'deepseek', baseURL: '' }, null)).toBe(false)
  })
})

describe('WAV encoding', () => {
  it('writes a 16-bit mono PCM header and clips samples', () => {
    const bytes = encodeWav(new Float32Array([0, 1, -1, 2]), 16000)
    const v = new DataView(bytes.buffer)
    const str = (o: number) => String.fromCharCode(...bytes.slice(o, o + 4))
    expect(str(0)).toBe('RIFF')
    expect(str(8)).toBe('WAVE')
    expect(v.getUint16(20, true)).toBe(1) // PCM
    expect(v.getUint16(22, true)).toBe(1) // mono
    expect(v.getUint32(24, true)).toBe(16000)
    expect(v.getUint16(34, true)).toBe(16) // bits
    expect(v.getUint32(40, true)).toBe(8) // 4 samples * 2 bytes
    expect(bytes.length).toBe(44 + 8)
    expect([v.getInt16(44, true), v.getInt16(46, true), v.getInt16(48, true), v.getInt16(50, true)]).toEqual([0, 32767, -32768, 32767])
  })
})

describe('voice policy', () => {
  it('reuses a voice approval for a while, never for typed conversations', () => {
    const now = 1_000_000
    expect(voiceApprovalStillValid({ voice: true, approvedUntil: now + 1, now })).toBe(true)
    expect(voiceApprovalStillValid({ voice: true, approvedUntil: now - 1, now })).toBe(false)
    expect(voiceApprovalStillValid({ voice: false, approvedUntil: now + VOICE_APPROVAL_MS, now })).toBe(false)
  })

  it('lets the pointer drift further in voice conversations', () => {
    expect(takeoverDistance(true)).toBeGreaterThan(takeoverDistance(false))
    expect(takeoverDistance(false)).toBe(24)
  })

  it('uses low DeepSeek effort for voice unless thinking is off', () => {
    expect(deepseekEffortFor('high', true)).toBe('low')
    expect(deepseekEffortFor('max', true)).toBe('low')
    expect(deepseekEffortFor('none', true)).toBe('none')
    expect(deepseekEffortFor('high', false)).toBe('high')
  })
})

describe('AgentRunner in voice conversations', () => {
  it('passes the conversation to the provider factory and marks computer sessions as voice', async () => {
    const conv: Conversation = { id: 'v1', title: '语音操控', createdAt: 0, updatedAt: 0, messages: [], computerUse: true, voice: true } as Conversation
    const computer = {
      beginTurn: () => {},
      ensure: vi.fn(async () => {}),
      run: vi.fn(async (): Promise<ToolResultContent[]> => [{ type: 'text', text: 'OK' }]),
      setActivity: () => {},
      endTurn: () => {}
    }
    const turns: Array<() => { parts: Part[]; stopReason: 'tool_use' | 'end_turn'; meta: object }> = [
      () => ({ parts: [{ type: 'tool_call', id: 't1', name: 'screenshot', input: {}, toolset: 'computer' }], stopReason: 'tool_use', meta: {} }),
      () => ({ parts: [{ type: 'text', text: '好了' }], stopReason: 'end_turn', meta: {} })
    ]
    let i = 0
    const provider: Provider = { kind: 'anthropic', model: 'claude-opus-5-5', computerForm: 'toolset', runTurn: async () => turns[i++]() as never }
    const factory = vi.fn(() => provider)
    const runner = new AgentRunner({
      store: { getConversation: async () => conv, saveConversation: async () => {}, getSettings: () => ({ maxSteps: 5 }) as Settings },
      provider: factory,
      tools: () => [],
      computer,
      emit: () => {},
      platform: 'darwin'
    } as never)
    await runner.send('v1', [{ type: 'text', text: '截个图' }])
    expect(factory).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'v1', voice: true }))
    expect(computer.ensure).toHaveBeenCalledWith(expect.any(String), { voice: true })
  })
})
