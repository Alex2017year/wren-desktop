import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatMessage, ConfirmAnswer, Conversation, Part, ScheduledTask, Settings, TaskRun } from '../src/shared/types'

vi.mock('electron', () => ({}))
const { nextRun, describeSchedule, scheduleError, normalizeSchedule, formatWhen, MIN_INTERVAL_MINUTES } = await import('../src/main/scheduler/schedule')
const { Scheduler, CATCH_UP_MS, MAX_TIMER_MS } = await import('../src/main/scheduler/scheduler')
const { executeTask, runHeader, summarize } = await import('../src/main/scheduler/execute')
const { schedulerTools, parseLocalTime } = await import('../src/main/scheduler/tools')
const { shouldNotify, notificationText } = await import('../src/main/scheduler/background')
const { AgentRunner } = await import('../src/main/agent/runner')
const { memoryTools } = await import('../src/main/memory/tools')
const { MemoryStore } = await import('../src/main/memory/store')
const { buildTools } = await import('../src/main/tools/registry')
type SchedulerData = import('../src/main/scheduler/scheduler').SchedulerData
type RunOutcome = import('../src/main/scheduler/scheduler').RunOutcome
type Provider = import('../src/main/agent/providers/types').Provider
type TurnOutput = import('../src/main/agent/providers/types').TurnOutput
type ToolContext = import('../src/main/tools/types').ToolContext

// Local times, so the tests pass in any time zone. 2026-12-23 is a Wednesday.
const at = (d: number, h: number, m = 0, month = 11): number => new Date(2026, month, d, h, m, 0, 0).getTime()
const MIN = 60_000

describe('schedule: when a task is next due', () => {
  it('daily: later today, else tomorrow', () => {
    const s = { kind: 'daily' as const, time: '09:00' }
    expect(nextRun(s, at(23, 8, 30))).toBe(at(23, 9))
    expect(nextRun(s, at(23, 9))).toBe(at(24, 9))
    expect(nextRun(s, at(23, 18))).toBe(at(24, 9))
  })

  it('daily on chosen weekdays skips the others (workdays: Friday evening -> Monday)', () => {
    const s = { kind: 'daily' as const, time: '09:00', days: [1, 2, 3, 4, 5] }
    expect(nextRun(s, at(25, 18))).toBe(at(28, 9)) // Fri 25th -> Mon 28th
    expect(nextRun({ kind: 'daily', time: '07:30', days: [0] }, at(23, 10))).toBe(at(27, 7, 30)) // Sunday only
  })

  it('daily crosses the month and year end', () => {
    expect(nextRun({ kind: 'daily', time: '00:05' }, at(31, 23, 59))).toBe(new Date(2027, 0, 1, 0, 5).getTime())
  })

  it('interval lines up on its anchor and skips slots already past', () => {
    const s = { kind: 'interval' as const, minutes: 30 }
    const anchor = at(23, 10)
    expect(nextRun(s, anchor, anchor)).toBe(at(23, 10, 30))
    expect(nextRun(s, at(23, 11, 47), anchor)).toBe(at(23, 12))
    // Below the minimum is treated as the minimum.
    expect(nextRun({ kind: 'interval', minutes: 1 }, anchor, anchor)).toBe(anchor + MIN_INTERVAL_MINUTES * MIN)
  })

  it('once: due once, then never', () => {
    const s = { kind: 'once' as const, at: at(24, 9) }
    expect(nextRun(s, at(23, 9))).toBe(at(24, 9))
    expect(nextRun(s, at(24, 9))).toBeNull()
  })

  it('reads the way a person says it', () => {
    const now = at(23, 8)
    expect(describeSchedule({ kind: 'daily', time: '09:00' }, now)).toBe('每天 09:00')
    expect(describeSchedule({ kind: 'daily', time: '09:00', days: [5, 1, 2, 3, 4] }, now)).toBe('工作日 09:00')
    expect(describeSchedule({ kind: 'daily', time: '10:00', days: [0, 6] }, now)).toBe('周末 10:00')
    expect(describeSchedule({ kind: 'daily', time: '18:00', days: [0, 1, 3] }, now)).toBe('每周一、三、日 18:00')
    expect(describeSchedule({ kind: 'interval', minutes: 30 }, now)).toBe('每 30 分钟')
    expect(describeSchedule({ kind: 'interval', minutes: 60 }, now)).toBe('每小时')
    expect(describeSchedule({ kind: 'interval', minutes: 180 }, now)).toBe('每 3 小时')
    expect(describeSchedule({ kind: 'once', at: at(24, 9) }, now)).toBe('明天 09:00 一次')
    expect(formatWhen(at(23, 14, 5), now)).toBe('今天 14:05')
    expect(formatWhen(at(30, 9), now)).toBe('12月30日 09:00')
  })

  it('refuses schedules that cannot work', () => {
    const now = at(23, 10)
    expect(scheduleError({ kind: 'interval', minutes: 2 }, now)).toMatch('最短每 5 分钟')
    expect(scheduleError({ kind: 'daily', time: '25:00' }, now)).toMatch('09:00')
    expect(scheduleError({ kind: 'daily', time: '9:00', days: [7] }, now)).toMatch('星期')
    expect(scheduleError({ kind: 'once', at: at(23, 9) }, now)).toMatch('已经过去')
    expect(scheduleError({ kind: 'once', at: now - 30_000 }, now)).toBeNull() // "now" from a picker
    expect(scheduleError({ kind: 'daily', time: '9:05', days: [1] }, now)).toBeNull()
    expect(normalizeSchedule({ kind: 'daily', time: '9:05', days: [3, 1, 1] })).toEqual({ kind: 'daily', time: '09:05', days: [1, 3] })
    expect(normalizeSchedule({ kind: 'daily', time: '09:05', days: [0, 1, 2, 3, 4, 5, 6] })).toEqual({ kind: 'daily', time: '09:05' })
  })
})

/** A scheduler with a fake clock, fake timers, in-memory storage and a controllable executor. */
function harness(start = at(23, 8, 59), initial?: SchedulerData) {
  let clock = start
  let saved: SchedulerData | undefined = initial
  const calls: Array<{ task: ScheduledTask; run: TaskRun; signal: AbortSignal; finish: (o: RunOutcome) => void }> = []
  let auto: RunOutcome | null = { status: 'ok', summary: '好了' }
  const s = new Scheduler({
    load: async () => (saved ? structuredClone(saved) : undefined),
    save: async (d) => void (saved = structuredClone(d)),
    now: () => clock,
    execute: (task, run, signal) =>
      new Promise<RunOutcome>((resolve) => {
        const finish = (o: RunOutcome): void => resolve(o)
        calls.push({ task, run, signal, finish })
        signal.addEventListener('abort', () => resolve({ status: 'stopped' }))
        if (auto) queueMicrotask(() => resolve(auto!))
      })
  })
  const finished: TaskRun[] = []
  s.on('finished', (_t: ScheduledTask, r: TaskRun) => finished.push(r))
  return {
    s,
    calls,
    finished,
    saved: () => saved,
    manual: () => void (auto = null),
    /** Move the clock and let timers fire. */
    advance: async (ms: number) => {
      const end = clock + ms
      while (clock < end) {
        const step = Math.min(MAX_TIMER_MS, end - clock)
        clock += step
        await vi.advanceTimersByTimeAsync(step)
      }
      await s.flush()
    }
  }
}

describe('Scheduler', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('runs a daily task at its time, then sets the next day', async () => {
    const h = harness()
    await h.s.init()
    const t = await h.s.create({ name: '早报', prompt: '总结新闻', schedule: { kind: 'daily', time: '09:00' } })
    expect(t.nextRunAt).toBe(at(23, 9))
    await h.advance(30_000)
    expect(h.calls).toHaveLength(0)
    await h.advance(60_000)
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0].task.prompt).toBe('总结新闻')
    expect(h.calls[0].run).toMatchObject({ dueAt: at(23, 9), status: 'running' })
    expect(h.s.get(t.id)!.nextRunAt).toBe(at(24, 9))
    expect(h.finished.at(-1)).toMatchObject({ status: 'ok', summary: '好了' })
    expect(h.s.recentRuns()[0]).toMatchObject({ status: 'ok', taskName: '早报' })
    h.s.dispose()
  })

  it('a one-off runs once and is then switched off', async () => {
    const h = harness()
    await h.s.init()
    const t = await h.s.create({ name: '提醒', prompt: 'x', schedule: { kind: 'once', at: at(23, 9, 5) } })
    await h.advance(10 * MIN)
    expect(h.calls).toHaveLength(1)
    expect(h.s.get(t.id)).toMatchObject({ enabled: false, nextRunAt: null })
    await h.advance(24 * 60 * MIN)
    expect(h.calls).toHaveLength(1)
    h.s.dispose()
  })

  it('a one-off set for "now" runs right away', async () => {
    const h = harness()
    await h.s.init()
    await h.s.create({ name: '马上', prompt: 'x', schedule: { kind: 'once', at: at(23, 8, 58, 11) } })
    await h.advance(1000)
    expect(h.calls).toHaveLength(1)
    h.s.dispose()
  })

  it('runs due tasks one at a time, in order', async () => {
    const h = harness()
    h.manual()
    await h.s.init()
    await h.s.create({ name: 'A', prompt: 'a', schedule: { kind: 'daily', time: '09:00' } })
    await h.s.create({ name: 'B', prompt: 'b', schedule: { kind: 'daily', time: '09:00' } })
    await h.advance(2 * MIN)
    expect(h.calls.map((c) => c.task.name)).toEqual(['A'])
    h.calls[0].finish({ status: 'ok' })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls.map((c) => c.task.name)).toEqual(['A', 'B'])
    h.s.dispose()
  })

  it('skips a slot while the last run of the same task is still going', async () => {
    const h = harness(at(23, 9, 59))
    h.manual()
    await h.s.init()
    await h.s.create({ name: '巡检', prompt: 'p', schedule: { kind: 'interval', minutes: 5 } })
    await h.advance(5 * MIN + 1000)
    expect(h.calls).toHaveLength(1)
    await h.advance(5 * MIN)
    expect(h.calls).toHaveLength(1)
    expect(h.finished.at(-1)).toMatchObject({ status: 'skipped' })
    h.s.dispose()
  })

  it('on start, runs a slot missed less than 12 hours ago once (late), and skips older ones', async () => {
    const h0 = harness()
    await h0.s.init()
    const recent = await h0.s.create({ name: '近', prompt: 'p', schedule: { kind: 'daily', time: '09:00' } })
    const old = await h0.s.create({ name: '远', prompt: 'p', schedule: { kind: 'once', at: at(23, 9, 30) } })
    h0.s.dispose()
    await h0.s.flush()
    const data = h0.saved()!
    // Wren was quit; it starts again at 20:00 (recent missed by 11h) — then once more two days later.
    const h = harness(at(23, 20), data)
    await h.s.init()
    await h.advance(1000)
    expect(h.calls.map((c) => c.task.name).sort()).toEqual(['近', '远'])
    expect(h.calls[0].run.late).toBe(true)
    expect(h.s.get(recent.id)!.nextRunAt).toBe(at(24, 9))
    h.s.dispose()

    const h2 = harness(at(26, 9) + CATCH_UP_MS + MIN, h.saved())
    await h2.s.init()
    await h2.advance(1000)
    expect(h2.calls).toHaveLength(0)
    expect(h2.finished.find((r) => r.taskId === recent.id)).toMatchObject({ status: 'missed' })
    expect(h2.s.get(recent.id)!.nextRunAt).toBeGreaterThan(at(26, 21))
    expect(h2.s.get(old.id)!.enabled).toBe(false)
    h2.s.dispose()
  })

  it('a run cut off by a crash is marked as not finished on start', async () => {
    const h = harness(at(23, 9), {
      version: 1,
      tasks: [],
      runs: [{ id: 'r1', taskId: 't', taskName: 'x', dueAt: 1, startedAt: 1, status: 'running' }]
    })
    await h.s.init()
    await h.s.flush()
    expect(h.s.recentRuns()[0]).toMatchObject({ status: 'error', summary: expect.stringContaining('没跑完') })
    expect(h.saved()!.runs[0].status).toBe('error')
    h.s.dispose()
  })

  it('run now leaves the schedule alone; stop and delete abort the run', async () => {
    const h = harness()
    h.manual()
    await h.s.init()
    const t = await h.s.create({ name: 'R', prompt: 'p', schedule: { kind: 'daily', time: '18:00' } })
    h.s.runNow(t.id)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0].run.manual).toBe(true)
    expect(() => h.s.runNow(t.id)).toThrow('已经在跑')
    h.s.stop(t.id)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls[0].signal.aborted).toBe(true)
    expect(h.s.recentRuns()[0].status).toBe('stopped')
    expect(h.s.get(t.id)!.nextRunAt).toBe(at(23, 18))

    h.s.runNow(t.id)
    await vi.advanceTimersByTimeAsync(0)
    await h.s.remove(t.id)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls[1].signal.aborted).toBe(true)
    expect(h.s.list()).toHaveLength(0)
    h.s.dispose()
  })

  it('switching off clears the next run; switching on and changing the time recompute it', async () => {
    const h = harness()
    await h.s.init()
    const t = await h.s.create({ name: 'S', prompt: 'p', schedule: { kind: 'daily', time: '09:00' } })
    expect((await h.s.setEnabled(t.id, false)).nextRunAt).toBeNull()
    await h.advance(5 * MIN)
    expect(h.calls).toHaveLength(0)
    expect((await h.s.setEnabled(t.id, true)).nextRunAt).toBe(at(24, 9))
    expect((await h.s.update(t.id, { schedule: { kind: 'daily', time: '12:00' } })).nextRunAt).toBe(at(23, 12))
    expect((await h.s.update(t.id, { name: '改名' })).nextRunAt).toBe(at(23, 12))
    h.s.dispose()
  })

  it('checks input', async () => {
    const h = harness()
    await h.s.init()
    await expect(h.s.create({ name: '', prompt: 'p', schedule: { kind: 'daily', time: '09:00' } })).rejects.toThrow('名字')
    await expect(h.s.create({ name: 'n', prompt: ' ', schedule: { kind: 'daily', time: '09:00' } })).rejects.toThrow('要 Wren 做什么')
    await expect(h.s.create({ name: 'n', prompt: 'p', schedule: { kind: 'interval', minutes: 1 } })).rejects.toThrow('5 分钟')
    expect(h.s.list()).toHaveLength(0)
    h.s.dispose()
  })

  it('keeps tasks and runs across restarts', async () => {
    const h = harness()
    await h.s.init()
    await h.s.create({ name: 'P', prompt: 'p', schedule: { kind: 'daily', time: '09:00', days: [3] }, notify: 'failure', target: 'same' })
    await h.advance(2 * MIN)
    h.s.dispose()
    const h2 = harness(at(23, 10), h.saved())
    await h2.s.init()
    expect(h2.s.list()[0]).toMatchObject({ name: 'P', notify: 'failure', target: 'same', nextRunAt: at(30, 9) })
    expect(h2.s.recentRuns()[0]).toMatchObject({ status: 'ok' })
    h2.s.dispose()
  })
})

// ---- Running one task: conversation, header, approvals, outcome. ----

function fakeStore() {
  const convs = new Map<string, Conversation>()
  let n = 0
  return {
    convs,
    store: {
      getConversation: async (id: string) => convs.get(id),
      saveConversation: async (c: Conversation) => void convs.set(c.id, c),
      newConversation: (init: Partial<Conversation>): Conversation => ({
        id: `c${++n}`,
        title: '新对话',
        createdAt: 0,
        updatedAt: 0,
        messages: [],
        computerUse: false,
        mode: 'work',
        ...init
      })
    }
  }
}

const task = (over: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id: 't1',
  name: '早报',
  prompt: '总结今天的新闻',
  schedule: { kind: 'daily', time: '09:00' },
  enabled: true,
  target: 'new',
  notify: 'always',
  source: 'user',
  createdAt: 0,
  updatedAt: 0,
  nextRunAt: null,
  ...over
})
const runOf = (over: Partial<TaskRun> = {}): TaskRun => ({ id: 'r1', taskId: 't1', taskName: '早报', dueAt: at(23, 9), startedAt: at(23, 9), status: 'running', ...over })
const assistant = (parts: Part[]): ChatMessage => ({ id: 'm', role: 'assistant', parts, createdAt: 0 })

describe('executeTask', () => {
  it('starts a new conversation with the header and the prompt, and denies every approval', async () => {
    const { store, convs } = fakeStore()
    const sent: Array<{ id: string; text: string; answer: ConfirmAnswer }> = []
    const runner = {
      isRunning: () => false,
      stop: vi.fn(),
      send: async (id: string, parts: Part[], opts?: { confirm?: (r: { title: string }) => Promise<ConfirmAnswer> }) => {
        const answer = await opts!.confirm!({ title: '发送邮件', action: 'x' } as never)
        sent.push({ id, text: (parts[0] as { text: string }).text, answer })
        return [assistant([{ type: 'text', text: '今天有 3 条新闻。\n\n草稿写好了，等你确认后发送。' }])]
      }
    }
    const out = await executeTask(task(), runOf(), new AbortController().signal, { store, runner, now: () => at(23, 9) })
    expect(out.status).toBe('ok')
    expect(out.summary).toBe('今天有 3 条新闻。 草稿写好了，等你确认后发送。（有 1 步要你确认，已跳过：发送邮件）')
    const conv = convs.get(out.conversationId!)!
    expect(conv.title).toBe('⏰ 早报 · 今天 09:00')
    expect(conv.computerUse).toBe(false)
    expect(sent[0].answer).toBe('deny')
    expect(sent[0].text).toMatch(/^\[定时任务「早报」· 按时自动运行。/)
    expect(sent[0].text).toContain('\n\n总结今天的新闻')
  })

  it('continues the task\'s own conversation, or skips when it is in use', async () => {
    const { store, convs } = fakeStore()
    convs.set('keep', { id: 'keep', title: '⏰ 早报', createdAt: 0, updatedAt: 0, messages: [], computerUse: false, mode: 'work' })
    const ids: string[] = []
    const runner = { isRunning: () => false, stop: vi.fn(), send: async (id: string) => (ids.push(id), [assistant([{ type: 'text', text: 'ok' }])]) }
    const out = await executeTask(task({ target: 'same', conversationId: 'keep' }), runOf(), new AbortController().signal, { store, runner })
    expect(out.conversationId).toBe('keep')
    expect(ids).toEqual(['keep'])

    const busy = await executeTask(task({ target: 'same', conversationId: 'keep' }), runOf(), new AbortController().signal, {
      store,
      runner,
      busyElsewhere: (id) => id === 'keep'
    })
    expect(busy).toMatchObject({ status: 'skipped', conversationId: 'keep' })
    expect(ids).toHaveLength(1)

    // Its conversation was deleted: a new one is made (and reported back to keep).
    const fresh = await executeTask(task({ target: 'same', conversationId: 'gone' }), runOf(), new AbortController().signal, { store, runner })
    expect(fresh.conversationId).not.toBe('gone')
    expect(convs.get(fresh.conversationId!)!.title).toBe('⏰ 早报')
  })

  it('reports an error notice as a failed run, and stopping stops the runner', async () => {
    const { store } = fakeStore()
    const err = await executeTask(task(), runOf(), new AbortController().signal, {
      store,
      runner: { isRunning: () => false, stop: () => {}, send: async () => [assistant([{ type: 'notice', level: 'error', text: '出错了：API Key 不对或已失效（401）。' }])] }
    })
    expect(err).toMatchObject({ status: 'error', summary: 'API Key 不对或已失效（401）。' })

    const ctrl = new AbortController()
    const stop = vi.fn()
    const p = executeTask(task(), runOf(), ctrl.signal, {
      store,
      runner: { isRunning: () => false, stop, send: () => new Promise<ChatMessage[]>((r) => setTimeout(() => r([]), 20)) }
    })
    await new Promise((r) => setTimeout(r, 5))
    ctrl.abort()
    expect((await p).status).toBe('stopped')
    expect(stop).toHaveBeenCalled()
  })

  it('the header says when a run is late or manual', () => {
    expect(runHeader({ name: 'X' }, { dueAt: at(23, 9), late: true }, at(23, 20))).toContain('本该 今天 09:00 运行')
    expect(runHeader({ name: 'X' }, { dueAt: 0, manual: true }, at(23, 20))).toContain('立即运行')
    expect(summarize([assistant([{ type: 'text', text: 'a'.repeat(400) }])]).text).toHaveLength(300)
  })

  it('with the real runner: a step that needs approval is refused and named in the result', async () => {
    const { store, convs } = fakeStore()
    const dir = await mkdtemp(join(tmpdir(), 'wren-sched-'))
    const memory = new MemoryStore(() => dir)
    // Memory without auto-save asks before each write: unattended, that ask is declined.
    const settings = { maxSteps: 5, memory: { enabled: true, autoSave: false } } as Settings
    const script: TurnOutput[] = [
      { parts: [{ type: 'tool_call', id: 'a', name: 'memory_write', input: { action: 'add', text: 'x', kind: 'other' } }], stopReason: 'tool_use', meta: {} },
      { parts: [{ type: 'text', text: '没记下，需要你同意。' }], stopReason: 'end_turn', meta: {} }
    ]
    let i = 0
    const provider: Provider = { kind: 'anthropic', model: 't', computerForm: 'toolset', runTurn: async () => script[i++] }
    const bg = new AgentRunner({
      store: { getConversation: store.getConversation, saveConversation: store.saveConversation, getSettings: () => settings },
      provider: () => provider,
      tools: () => memoryTools(memory, () => settings.memory),
      computer: { beginTurn: () => {}, ensure: async () => {}, run: async () => [], setActivity: () => {}, endTurn: () => {} },
      emit: () => {},
      confirm: async () => 'deny'
    })
    const out = await executeTask(task(), runOf(), new AbortController().signal, { store, runner: bg })
    expect(out.status).toBe('ok')
    expect(out.summary).toContain('已跳过：Wren 想记下这条')
    expect((await memory.read()).items).toHaveLength(0)
    const result = convs.get(out.conversationId!)!.messages.flatMap((m) => m.parts).find((p) => p.type === 'tool_result')
    expect(result).toMatchObject({ isError: true })
  })
})

describe('schedule_task tool', () => {
  const ctx = (answer: ConfirmAnswer, conversationId = 'conv-9'): ToolContext & { asked: string[] } => {
    const asked: string[] = []
    return {
      asked,
      signal: new AbortController().signal,
      conversationId,
      ensureComputerSession: async () => {},
      setActivity: () => {},
      confirm: async (r) => (asked.push(`${r.title}|${r.action}`), answer)
    }
  }

  it('asks first; a no makes nothing, a yes makes the task', async () => {
    vi.useFakeTimers()
    const h = harness(at(23, 10))
    await h.s.init()
    const [tool] = schedulerTools(h.s, () => at(23, 10))
    const input = { action: 'create', name: '站会提醒', prompt: '提醒我准备站会', daily_time: '9:50', days: [1, 2, 3, 4, 5] }
    const no = ctx('deny')
    await expect(tool.run(tool.schema.parse(input), no)).rejects.toThrow('declined')
    expect(no.asked[0]).toContain('「站会提醒」· 工作日 09:50')
    expect(h.s.list()).toHaveLength(0)

    const out = await tool.run(tool.schema.parse(input), ctx('once'))
    expect(JSON.stringify(out)).toContain('Next run: 明天 09:50')
    expect(h.s.list()[0]).toMatchObject({ source: 'model', target: 'new', schedule: { kind: 'daily', time: '09:50', days: [1, 2, 3, 4, 5] } })

    await tool.run(tool.schema.parse({ action: 'create', name: '回看', prompt: '看看 PR 有没有人评论', in_minutes: 20, continue_here: true }), ctx('once', 'conv-9'))
    expect(h.s.list()[1]).toMatchObject({ target: 'same', conversationId: 'conv-9', nextRunAt: at(23, 10, 20) })

    const listed = await tool.run(tool.schema.parse({ action: 'list' }), ctx('once'))
    expect(JSON.stringify(listed)).toContain('Local time now: 2026-12-23 10:00 (周三)')
    await expect(tool.run(tool.schema.parse({ action: 'create', name: 'x', prompt: 'y', in_minutes: 5, every_minutes: 10 }), ctx('once'))).rejects.toThrow('exactly one')
    await expect(tool.run(tool.schema.parse({ action: 'create', name: 'x', prompt: 'y', every_minutes: 1 }), ctx('once'))).rejects.toThrow('5 分钟')
    h.s.dispose()
    vi.useRealTimers()
  })

  it('reads local times', () => {
    expect(parseLocalTime('2026-12-24 09:30')).toBe(at(24, 9, 30))
    expect(parseLocalTime('2026-12-24T09:30')).toBe(at(24, 9, 30))
    expect(parseLocalTime('明天')).toBeNull()
  })

  it('is offered in work mode, not in chat mode', () => {
    const t = schedulerTools({} as never)
    const deps = { browser: {} as never, helper: {} as never, capturer: {} as never, scheduler: t }
    expect(buildTools(deps, { mode: 'work', computerUse: false }).map((x) => x.name)).toContain('schedule_task')
    expect(buildTools(deps, { mode: 'chat', computerUse: false })).toHaveLength(0)
  })
})

describe('notifications', () => {
  it('follow the task\'s setting', () => {
    expect(shouldNotify({ notify: 'always' }, { status: 'ok' })).toBe(true)
    expect(shouldNotify({ notify: 'failure' }, { status: 'ok' })).toBe(false)
    expect(shouldNotify({ notify: 'failure' }, { status: 'error' })).toBe(true)
    expect(shouldNotify({ notify: 'failure' }, { status: 'missed' })).toBe(true)
    expect(shouldNotify({ notify: 'always' }, { status: 'skipped' })).toBe(false)
    expect(shouldNotify({ notify: 'always' }, { status: 'stopped' })).toBe(false)
    expect(shouldNotify({ notify: 'never' }, { status: 'error' })).toBe(false)
  })

  it('say which task and what came of it', () => {
    expect(notificationText({ name: '早报' }, { status: 'ok', summary: '今天有 3 条\n新闻', late: true })).toEqual({ title: 'Wren · 早报', body: '（补跑）今天有 3 条 新闻' })
    expect(notificationText({ name: '早报' }, { status: 'error', summary: '' }).title).toBe('Wren · 早报 没做成')
  })
})
