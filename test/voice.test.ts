import { describe, expect, it, vi } from 'vitest'
import type { ChatMessage, Conversation, Settings, VoiceState } from '../src/shared/types'

vi.mock('electron', () => ({}))
const { VoiceController, lastAssistantText } = await import('../src/main/voice/controller')
const { DEFAULT_VOICE } = await import('../src/main/store')

function setup(opts: { mode?: 'drive' | 'guide'; front?: string; confirm?: boolean; heard?: string } = {}) {
  const settings = { voice: { ...DEFAULT_VOICE, mode: opts.mode ?? 'drive', hasKey: true } } as unknown as Settings
  const calls: Array<[string, unknown]> = []
  const helper = {
    call: vi.fn(async (cmd: string, args?: unknown) => {
      calls.push([cmd, args])
      if (cmd === 'apps') return [{ name: opts.front ?? 'Finder', active: true }]
      if (cmd === 'cursor') return { x: 100, y: 200 }
      return {}
    })
  }
  const convs = new Map<string, Conversation>()
  let n = 0
  const store = {
    newConversation: vi.fn((init: Partial<Conversation>) => ({ id: `v${++n}`, title: '', createdAt: 0, updatedAt: 0, messages: [], computerUse: false, ...init }) as Conversation),
    saveConversation: vi.fn(async (c: Conversation) => void convs.set(c.id, c)),
    getConversation: vi.fn(async (id: string) => convs.get(id))
  }
  const reply: ChatMessage = { id: 'm', role: 'assistant', createdAt: 0, parts: [{ type: 'text', text: '已经打开了。' }] }
  const runner = { send: vi.fn(async () => [reply]), stop: vi.fn(), isRunning: vi.fn(() => false) }
  const states: VoiceState[] = []
  let now = 1_000_000
  const c = new VoiceController({
    settings: () => settings,
    apiKey: () => 'k',
    helper: helper as never,
    runner,
    store,
    markAct: vi.fn(async () => {}),
    clearMarks: vi.fn(),
    confirm: vi.fn(async () => opts.confirm ?? false),
    conversationChanged: vi.fn(),
    pushState: (s) => states.push(s),
    transcribe: vi.fn(async () => opts.heard ?? '往下滚'),
    now: () => now
  })
  return { c, calls, runner, store, states, last: () => states.at(-1)!, tick: (ms: number) => (now += ms) }
}

describe('VoiceController', () => {
  it('runs an instant command without the model', async () => {
    const { c, calls, runner, last } = setup()
    await c.handleAudio(new Uint8Array([1]), 'audio/webm')
    expect(calls.find(([cmd]) => cmd === 'scroll')).toEqual(['scroll', { direction: 'down', amount: 6 }])
    expect(runner.send).not.toHaveBeenCalled()
    expect(last()).toMatchObject({ phase: 'done', heard: '往下滚' })
  })

  it('repeats the last scroll at half size', async () => {
    const { c, calls, tick } = setup()
    await c.handleText('往下翻一页')
    tick(3000)
    await c.handleText('再往下一点')
    const scrolls = calls.filter(([cmd]) => cmd === 'scroll').map(([, a]) => a)
    expect(scrolls).toEqual([{ direction: 'down', amount: 15 }, { direction: 'down', amount: 8 }])
  })

  it('asks before pressing return, and does nothing on no', async () => {
    const { c, calls, last } = setup({ confirm: false })
    await c.handleText('按回车')
    expect(calls.some(([cmd]) => cmd === 'key')).toBe(false)
    expect(last().status).toContain('没有按')
  })

  it('marks the spot before an instant click', async () => {
    const { c, calls } = setup()
    await c.handleText('双击')
    expect(calls.find(([cmd]) => cmd === 'click')).toEqual(['click', { x: 100, y: 200, button: 'left', count: 2 }])
  })

  it('sends other requests to a voice conversation and reuses it for follow-ups', async () => {
    const { c, runner, store, last, tick } = setup()
    await c.handleText('帮我在日历里加一个明天下午三点的会')
    expect(runner.send).toHaveBeenCalledTimes(1)
    expect(store.newConversation).toHaveBeenCalledWith(expect.objectContaining({ computerUse: true, guide: false, voice: true }))
    expect(last()).toMatchObject({ phase: 'done', reply: '已经打开了。', conversationId: 'v1' })
    tick(60_000)
    await c.handleText('改成四点')
    expect(store.newConversation).toHaveBeenCalledTimes(1)
    tick(10 * 60_000)
    await c.handleText('再加一个周五的')
    expect(store.newConversation).toHaveBeenCalledTimes(2)
  })

  it('guide mode never runs instant commands and turns off acting tools', async () => {
    const { c, calls, runner, store } = setup({ mode: 'guide' })
    await c.handleText('往下滚')
    expect(calls.some(([cmd]) => cmd === 'scroll')).toBe(false)
    expect(runner.send).toHaveBeenCalledTimes(1)
    expect(store.newConversation).toHaveBeenCalledWith(
      expect.objectContaining({ guide: true, disabledPlugins: ['builtin:browser', 'builtin:im'] })
    )
  })

  it('shows the run\'s error in the bar instead of claiming success', async () => {
    const { c, runner, last } = setup()
    runner.send.mockResolvedValueOnce([{ id: 'n', role: 'assistant', createdAt: 0, parts: [{ type: 'notice', level: 'error', text: '出错了：没有 API Key' }] }])
    await c.handleText('帮我整理桌面')
    expect(last()).toMatchObject({ phase: 'error', status: '出错了：没有 API Key' })
  })

  it('takes the last assistant text for the bar', () => {
    expect(
      lastAssistantText([
        { id: '1', role: 'assistant', createdAt: 0, parts: [{ type: 'text', text: '先截图' }] },
        { id: '2', role: 'user', createdAt: 0, parts: [] },
        { id: '3', role: 'assistant', createdAt: 0, parts: [{ type: 'thinking', text: 'x' }, { type: 'text', text: '好了' }] }
      ])
    ).toBe('好了')
  })
})
