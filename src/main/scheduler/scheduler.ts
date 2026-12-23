import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { ScheduledTask, TaskInput, TaskRun, TaskRunStatus } from '@shared/types'
import { nextRun, normalizeSchedule, scheduleError } from './schedule'

/** A due time missed by more than this (Wren was quit, the computer was off) is skipped, not run late. */
export const CATCH_UP_MS = 12 * 3_600_000
/** Running more than this after the due time counts as late (shown on the run). */
export const LATE_MS = 2 * 60_000
/** The timer never sleeps longer than this, so sleep/wake and clock changes are noticed. */
export const MAX_TIMER_MS = 60_000
export const MAX_RUNS = 200
export const MAX_TASKS = 50
export const MAX_PROMPT = 8000

export interface SchedulerData {
  version: 1
  tasks: ScheduledTask[]
  runs: TaskRun[]
}

export interface RunOutcome {
  status: Extract<TaskRunStatus, 'ok' | 'error' | 'skipped' | 'stopped'>
  conversationId?: string
  summary?: string
}

export interface SchedulerDeps {
  load: () => Promise<SchedulerData | undefined>
  save: (d: SchedulerData) => Promise<void>
  /** Runs one task to the end. The signal aborts when the user stops it or deletes the task. */
  execute: (task: ScheduledTask, run: TaskRun, signal: AbortSignal) => Promise<RunOutcome>
  now?: () => number
}

interface QueueItem {
  taskId: string
  dueAt: number
  late: boolean
  manual: boolean
}

export class SchedulerError extends Error {}

/**
 * 定时任务: keeps the task list, wakes at the next due time and runs due tasks one at a time.
 * Like Claude Code's routines and Codex automations, but on this computer: runs happen while Wren
 * is running (window open or not). A time missed while Wren was off runs once on start if it is
 * less than CATCH_UP_MS old; older ones are recorded as missed. Events: 'changed', 'finished'.
 */
export class Scheduler extends EventEmitter {
  private tasks: ScheduledTask[] = []
  private runs: TaskRun[] = []
  private queue: QueueItem[] = []
  private current: { taskId: string; runId: string; ctrl: AbortController } | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private saving: Promise<void> = Promise.resolve()
  private disposed = false
  private ready = false
  /** Pause the queue (tests, or while the app quits). */
  paused = false

  constructor(private deps: SchedulerDeps) {
    super()
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  async init(): Promise<void> {
    const d = await this.deps.load().catch(() => undefined)
    this.tasks = Array.isArray(d?.tasks) ? d!.tasks.filter((t) => t && typeof t.id === 'string') : []
    this.runs = Array.isArray(d?.runs) ? d!.runs.filter((r) => r && typeof r.id === 'string') : []
    // A run still marked running was cut off when Wren quit or crashed.
    let fixed = false
    for (const r of this.runs)
      if (r.status === 'running') {
        r.status = 'error'
        r.endedAt = r.endedAt ?? r.startedAt
        r.summary = 'Wren 退出时这次还没跑完。'
        fixed = true
      }
    this.ready = true
    if (fixed) this.persist()
    this.check()
  }

  list(): ScheduledTask[] {
    return this.tasks.map((t) => ({ ...t }))
  }

  recentRuns(limit = 50): TaskRun[] {
    return this.runs.slice(0, limit).map((r) => ({ ...r }))
  }

  get(id: string): ScheduledTask | undefined {
    const t = this.tasks.find((x) => x.id === id)
    return t ? { ...t } : undefined
  }

  runningTaskId(): string | null {
    return this.current?.taskId ?? null
  }

  isQueued(taskId: string): boolean {
    return this.queue.some((q) => q.taskId === taskId)
  }

  private validate(input: TaskInput): void {
    if (!input.name?.trim()) throw new SchedulerError('给任务起个名字。')
    if (!input.prompt?.trim()) throw new SchedulerError('写上要 Wren 做什么。')
    if (input.prompt.length > MAX_PROMPT) throw new SchedulerError(`要做的事最长 ${MAX_PROMPT} 字。`)
    const err = scheduleError(input.schedule, this.now())
    if (err) throw new SchedulerError(err)
    if (input.target === 'same' && input.conversationId !== undefined && !/^[\w-]+$/.test(input.conversationId))
      throw new SchedulerError('对话 id 不对。')
  }

  /** First due time for a newly set schedule: a one-off picked for "now" runs right away. */
  private firstDue(t: ScheduledTask, now: number): number | null {
    if (!t.enabled) return null
    if (t.schedule.kind === 'once') return Math.max(t.schedule.at, now)
    return nextRun(t.schedule, now, now)
  }

  async create(input: TaskInput, source: ScheduledTask['source'] = 'user'): Promise<ScheduledTask> {
    this.validate(input)
    if (this.tasks.length >= MAX_TASKS) throw new SchedulerError(`最多 ${MAX_TASKS} 个定时任务，先删掉几个不用的。`)
    const now = this.now()
    const t: ScheduledTask = {
      id: `t${randomUUID().replace(/-/g, '').slice(0, 10)}`,
      name: input.name.trim().slice(0, 80),
      prompt: input.prompt.trim(),
      schedule: normalizeSchedule(input.schedule),
      enabled: input.enabled !== false,
      target: input.target === 'same' ? 'same' : 'new',
      ...(input.target === 'same' && input.conversationId ? { conversationId: input.conversationId } : {}),
      notify: input.notify === 'failure' || input.notify === 'never' ? input.notify : 'always',
      source,
      createdAt: now,
      updatedAt: now,
      nextRunAt: null
    }
    t.nextRunAt = this.firstDue(t, now)
    this.tasks.push(t)
    this.changed()
    return { ...t }
  }

  async update(id: string, patch: Partial<TaskInput>): Promise<ScheduledTask> {
    const t = this.tasks.find((x) => x.id === id)
    if (!t) throw new SchedulerError('这个定时任务已经不在了。')
    const merged: TaskInput = {
      name: patch.name ?? t.name,
      prompt: patch.prompt ?? t.prompt,
      // An unchanged one-off in the past is fine while editing other fields.
      schedule: patch.schedule ?? (t.schedule.kind === 'once' && patch.enabled !== true ? { kind: 'once', at: Math.max(t.schedule.at, this.now()) } : t.schedule),
      enabled: patch.enabled ?? t.enabled,
      target: patch.target ?? t.target,
      conversationId: patch.conversationId ?? t.conversationId,
      notify: patch.notify ?? t.notify
    }
    this.validate(merged)
    const now = this.now()
    const scheduleChanged = !!patch.schedule && JSON.stringify(normalizeSchedule(patch.schedule)) !== JSON.stringify(t.schedule)
    const turnedOn = patch.enabled === true && !t.enabled
    t.name = merged.name.trim().slice(0, 80)
    t.prompt = merged.prompt.trim()
    if (patch.schedule) t.schedule = normalizeSchedule(patch.schedule)
    t.enabled = merged.enabled !== false
    t.target = merged.target === 'same' ? 'same' : 'new'
    if (t.target === 'same') {
      if (merged.conversationId) t.conversationId = merged.conversationId
    } else delete t.conversationId
    t.notify = merged.notify ?? 'always'
    t.updatedAt = now
    if (!t.enabled) t.nextRunAt = null
    else if (scheduleChanged || turnedOn || t.nextRunAt === null) t.nextRunAt = this.firstDue(t, now)
    this.changed()
    return { ...t }
  }

  async setEnabled(id: string, on: boolean): Promise<ScheduledTask> {
    return this.update(id, { enabled: on })
  }

  async remove(id: string): Promise<void> {
    this.queue = this.queue.filter((q) => q.taskId !== id)
    if (this.current?.taskId === id) this.current.ctrl.abort('deleted')
    this.tasks = this.tasks.filter((t) => t.id !== id)
    this.changed()
  }

  /** Runs a task now, outside its schedule (which stays as it is). */
  runNow(id: string): void {
    const t = this.tasks.find((x) => x.id === id)
    if (!t) throw new SchedulerError('这个定时任务已经不在了。')
    if (this.current?.taskId === id || this.isQueued(id)) throw new SchedulerError('这个任务已经在跑或排着队了。')
    this.queue.push({ taskId: id, dueAt: this.now(), late: false, manual: true })
    this.emitChange()
    void this.pump()
  }

  /** Stops the task's current run, and drops it from the queue. */
  stop(id: string): void {
    const before = this.queue.length
    this.queue = this.queue.filter((q) => q.taskId !== id)
    if (this.current?.taskId === id) this.current.ctrl.abort('user')
    else if (before !== this.queue.length) this.emitChange()
  }

  /** Look for due tasks now (also called after the computer wakes up). */
  check(): void {
    if (!this.ready || this.disposed) return
    const changed = this.collectDue(this.now())
    if (changed) this.changed()
    void this.pump()
    this.arm()
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.current?.ctrl.abort('quit')
  }

  /** Waits for pending writes (tests and quitting). */
  flush(): Promise<void> {
    return this.saving
  }

  private collectDue(now: number): boolean {
    let changed = false
    for (const t of this.tasks) {
      if (!t.enabled || t.nextRunAt === null || t.nextRunAt > now) continue
      const due = t.nextRunAt
      // Next slot first, so a task is never queued twice for the same time.
      t.nextRunAt = t.schedule.kind === 'once' ? null : nextRun(t.schedule, now, due)
      changed = true
      if (now - due > CATCH_UP_MS) {
        this.record(t, due, 'missed', `错过了：那时 Wren 没在运行（超过 ${CATCH_UP_MS / 3_600_000} 小时就不补跑）。`)
        if (t.schedule.kind === 'once') t.enabled = false
        continue
      }
      if (this.current?.taskId === t.id || this.isQueued(t.id)) {
        this.record(t, due, 'skipped', '上一次还没跑完，这次跳过。')
        continue
      }
      this.queue.push({ taskId: t.id, dueAt: due, late: now - due > LATE_MS, manual: false })
    }
    return changed
  }

  private record(t: ScheduledTask, dueAt: number, status: TaskRunStatus, summary: string): TaskRun {
    const now = this.now()
    const run: TaskRun = { id: randomUUID(), taskId: t.id, taskName: t.name, dueAt, startedAt: now, endedAt: now, status, summary }
    this.addRun(run)
    this.emit('finished', { ...t }, { ...run })
    return run
  }

  private addRun(run: TaskRun): void {
    this.runs.unshift(run)
    if (this.runs.length > MAX_RUNS) this.runs.length = MAX_RUNS
  }

  private async pump(): Promise<void> {
    if (this.current || this.paused || this.disposed) return
    const item = this.queue.shift()
    if (!item) return
    const task = this.tasks.find((t) => t.id === item.taskId)
    if (!task) return void this.pump()
    const run: TaskRun = {
      id: randomUUID(),
      taskId: task.id,
      taskName: task.name,
      dueAt: item.dueAt,
      startedAt: this.now(),
      status: 'running',
      ...(item.late ? { late: true } : {}),
      ...(item.manual ? { manual: true } : {})
    }
    const ctrl = new AbortController()
    this.current = { taskId: task.id, runId: run.id, ctrl }
    this.addRun(run)
    this.changed()
    let outcome: RunOutcome
    try {
      outcome = await this.deps.execute({ ...task }, { ...run }, ctrl.signal)
    } catch (e) {
      outcome = { status: ctrl.signal.aborted ? 'stopped' : 'error', summary: e instanceof Error ? e.message : String(e) }
    }
    if (ctrl.signal.aborted && outcome.status !== 'error') outcome = { ...outcome, status: 'stopped', summary: outcome.summary || '已停止。' }
    run.status = outcome.status
    run.endedAt = this.now()
    if (outcome.conversationId) run.conversationId = outcome.conversationId
    if (outcome.summary) run.summary = outcome.summary.slice(0, 500)
    const live = this.tasks.find((t) => t.id === task.id)
    if (live) {
      // A one-off is done after its scheduled run; it stays in the list, switched off.
      if (live.schedule.kind === 'once' && !item.manual) {
        live.enabled = false
        live.nextRunAt = null
      }
      if (live.target === 'same' && outcome.conversationId && live.conversationId !== outcome.conversationId) live.conversationId = outcome.conversationId
    }
    this.current = null
    this.changed()
    this.emit('finished', live ? { ...live } : { ...task }, { ...run })
    void this.pump()
    this.arm()
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.disposed) return
    const next = Math.min(...this.tasks.filter((t) => t.enabled && t.nextRunAt !== null).map((t) => t.nextRunAt as number))
    if (!Number.isFinite(next)) return
    const delay = Math.max(0, Math.min(MAX_TIMER_MS, next - this.now()))
    this.timer = setTimeout(() => this.check(), delay)
    // Don't keep a Node process (tests) alive just for the timer; Electron keeps itself alive.
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  private changed(): void {
    this.persist()
    this.emitChange()
    this.arm()
  }

  private emitChange(): void {
    this.emit('changed')
  }

  private persist(): void {
    const data: SchedulerData = { version: 1, tasks: this.tasks.map((t) => ({ ...t })), runs: this.runs.map((r) => ({ ...r })) }
    this.saving = this.saving.then(() => this.deps.save(data)).catch((e) => console.error('scheduler save failed', e))
  }
}
