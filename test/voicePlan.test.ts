import { describe, expect, it, vi } from 'vitest'
import type { Conversation, Settings, VoiceState } from '../src/shared/types'

vi.mock('electron', () => ({}))
const { VoiceController } = await import('../src/main/voice/controller')
const { DEFAULT_VOICE } = await import('../src/main/store')
type PlanOptions = import('../src/main/voice/controller').PlanOptions
type PlannerResult = import('../src/main/voice/planner').PlannerResult

function setup(plan: (text: string, o: PlanOptions) => Promise<PlannerResult>, approve = true) {
  const settings = { voice: { ...DEFAULT_VOICE, mode: 'drive', hasKey: true } } as unknown as Settings
  const convs = new Map<string, Conversation>()
  let n = 0
  const store = {
    newConversation: vi.fn((init: Partial<Conversation>) => ({ id: `v${++n}`, title: '', createdAt: 0, updatedAt: 0, messages: [], computerUse: false, ...init }) as Conversation),
    saveConversation: vi.fn(async (c: Conversation) => void convs.set(c.id, structuredClone(c))),
    getConversation: vi.fn(async (id: string) => structuredClone(convs.get(id)))
  }
  const runner = { send: vi.fn(async () => []), stop: vi.fn(), isRunning: vi.fn(() => false) }
  const states: VoiceState[] = []
  let now = 1_000_000
  const approveFn = vi.fn(async () => approve)
  const planFn = vi.fn(plan)
  const c = new VoiceController({
    settings: () => settings,
    apiKey: () => 'k',
    helper: { call: vi.fn(async () => [{ name: 'Wren', active: true }]) } as never,
    runner,
    store,
    confirm: vi.fn(async () => true),
    approve: approveFn,
    conversationChanged: vi.fn(),
    pushState: (s) => states.push(s),
    now: () => now,
    plan: planFn
  })
  return { c, convs, runner, planFn, approveFn, last: () => states.at(-1)!, tick: (ms: number) => (now += ms) }
}

const ok = (summary: string): PlannerResult => ({ done: true, summary, turns: 1, log: ['press cmd+t → ok'] })

describe('voice drive with the streaming planner', () => {
  it('sends non-instant requests to the planner, aimed at the app that was in front', async () => {
    const s = setup(async () => ok('新标签页打开了'))
    s.c.setTargetApp('Safari')
    await s.c.handleText('帮我在 Safari 里开个新标签页然后搜天气')
    expect(s.planFn).toHaveBeenCalledOnce()
    expect(s.planFn.mock.calls[0][1].target).toBe('Safari')
    expect(s.runner.send).not.toHaveBeenCalled()
    expect(s.last()).toMatchObject({ phase: 'done', reply: '新标签页打开了' })
    const conv = [...s.convs.values()][0]
    expect(conv.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(JSON.stringify(conv.messages[1])).toContain('press cmd+t')
  })

  it('asks once, then not again for a few minutes', async () => {
    const s = setup(async () => ok('好'))
    await s.c.handleText('打开计算器算一下 12 乘 8')
    s.tick(60_000)
    await s.c.handleText('再把结果复制一下')
    expect(s.approveFn).toHaveBeenCalledOnce()
    s.tick(10 * 60_000)
    await s.c.handleText('关掉计算器窗口吧谢谢')
    expect(s.approveFn).toHaveBeenCalledTimes(2)
  })

  it('does nothing when the user says no', async () => {
    const s = setup(async () => ok('x'), false)
    await s.c.handleText('帮我把这个文件发给老板')
    expect(s.planFn).not.toHaveBeenCalled()
    expect(s.last()).toMatchObject({ phase: 'done', status: '没有操作。' })
  })

  it('reports why a plan stopped early', async () => {
    const s = setup(async (_t, o) => {
      o.stop('kill')
      throw new Error('stopped')
    })
    await s.c.handleText('一直往下翻直到看到评论区')
    expect(s.last()).toMatchObject({ phase: 'done', status: expect.stringContaining('Esc') })
  })

  it('cancel aborts a running plan', async () => {
    let seen: AbortSignal | null = null
    const s = setup(
      (_t, o) =>
        new Promise((_r, reject) => {
          seen = o.signal
          o.signal.addEventListener('abort', () => reject(new Error('stopped')))
        })
    )
    const running = s.c.handleText('帮我整理一下桌面上的截图文件')
    await new Promise((r) => setTimeout(r, 5))
    s.c.cancel()
    await running
    expect(seen!.aborted).toBe(true)
  })
})
