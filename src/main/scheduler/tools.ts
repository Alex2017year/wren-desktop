import { z } from 'zod'
import type { TaskSchedule } from '@shared/types'
import { defineTool, text, ToolDeclined, type ToolSpec } from '../tools/types'
import type { Scheduler } from './scheduler'
import { SchedulerError } from './scheduler'
import { describeSchedule, formatWhen, normalizeSchedule, scheduleError } from './schedule'

const pad = (n: number): string => String(n).padStart(2, '0')
function localNow(now: number): string {
  const d = new Date(now)
  const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} (${wd})`
}

/** "2026-12-24 09:00" in local time, or an ISO time with a zone. */
export function parseLocalTime(s: string): number | null {
  const r = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/.exec(s.trim())
  if (r) return new Date(+r[1], +r[2] - 1, +r[3], +r[4], +r[5], 0, 0).getTime()
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : null
}

const DAY = z.number().int().min(0).max(6)

/**
 * schedule_task: Wren sets up a scheduled task from a conversation ("每天早上 9 点帮我…",
 * "20 分钟后提醒我…"). Making one always asks the user first, so a background run (where nobody
 * can answer) can never schedule more work for itself.
 */
export function schedulerTools(scheduler: Scheduler, now: () => number = Date.now): ToolSpec[] {
  return [
    defineTool({
      name: 'schedule_task',
      group: 'control',
      description:
        'Set up or list scheduled tasks: work Wren does on its own later or on a repeat, even with its window closed, ' +
        'and reports with a system notification. Use it when the user asks for something at a time ("every weekday at 9", ' +
        '"in 20 minutes", "check this every hour"). The user is asked to approve each new task. ' +
        'action "list" shows existing tasks and the current local time. For "create": name (short), prompt (the full ' +
        'instruction for the future run, self-contained: the run sees only it, or this conversation if continue_here), and ' +
        'one schedule: in_minutes (a one-off N minutes from now), at ("YYYY-MM-DD HH:MM" local, a one-off), daily_time ' +
        '("HH:MM" local, with optional days 0=Sun..6=Sat), or every_minutes (repeat, at least 5). continue_here: runs continue ' +
        'this conversation instead of starting a new one each time. Runs cannot use computer use and cannot get approvals.',
      schema: z.object({
        action: z.enum(['create', 'list']),
        name: z.string().max(80).optional(),
        prompt: z.string().max(8000).optional(),
        in_minutes: z.number().positive().max(60 * 24 * 365).optional(),
        at: z.string().max(40).optional(),
        daily_time: z.string().max(5).optional(),
        days: z.array(DAY).max(7).optional(),
        every_minutes: z.number().int().positive().optional(),
        continue_here: z.boolean().optional(),
        notify: z.enum(['always', 'failure', 'never']).optional()
      }),
      describe: (i) => (i.action === 'list' ? '查看定时任务' : `建定时任务 “${(i.name ?? '').slice(0, 20)}”`),
      run: async (i, ctx) => {
        const t = now()
        if (i.action === 'list') {
          const tasks = scheduler.list()
          const lines = tasks.map(
            (x) =>
              `- ${x.name}: ${describeSchedule(x.schedule, t)}; ${x.enabled ? (x.nextRunAt ? `next ${formatWhen(x.nextRunAt, t)}` : 'not scheduled') : 'off'}`
          )
          return text(`Local time now: ${localNow(t)}.\n${lines.length ? lines.join('\n') : 'No scheduled tasks yet.'}`)
        }
        if (!i.name?.trim() || !i.prompt?.trim()) throw new Error('"create" needs name and prompt.')
        const picks = [i.in_minutes !== undefined, !!i.at, !!i.daily_time, i.every_minutes !== undefined].filter(Boolean).length
        if (picks !== 1) throw new Error('Give exactly one of in_minutes, at, daily_time, every_minutes.')
        let schedule: TaskSchedule
        if (i.in_minutes !== undefined) schedule = { kind: 'once', at: t + Math.round(i.in_minutes * 60_000) }
        else if (i.at) {
          const at = parseLocalTime(i.at)
          if (at === null) throw new Error(`Can't read "${i.at}". Use "YYYY-MM-DD HH:MM" local time. Local time now: ${localNow(t)}.`)
          schedule = { kind: 'once', at }
        } else if (i.daily_time) schedule = { kind: 'daily', time: i.daily_time, ...(i.days?.length ? { days: i.days } : {}) }
        else schedule = { kind: 'interval', minutes: i.every_minutes! }

        // Check before asking, so the user is never asked about a task that can't be made.
        const bad = scheduleError(schedule, t)
        if (bad) throw new Error(`${bad} Local time now: ${localNow(t)}.`)
        schedule = normalizeSchedule(schedule)
        const when = describeSchedule(schedule, t)
        const answer = await ctx.confirm({
          title: 'Wren 想建一个定时任务',
          action: `「${i.name.trim()}」· ${when}\n\n每次要做：${i.prompt.trim().slice(0, 600)}`,
          details: `到时间 Wren 会自己运行（窗口关着也会），结果用系统通知告诉你。运行时不会操控电脑，需要确认的操作一律跳过。可以随时在「定时任务」里改、停或删。${i.continue_here ? '\n每次都接在这个对话里。' : ''}`
        })
        if (answer === 'deny') throw new ToolDeclined('The user declined. No task was created; carry on.')
        try {
          const task = await scheduler.create(
            {
              name: i.name,
              prompt: i.prompt,
              schedule,
              target: i.continue_here ? 'same' : 'new',
              ...(i.continue_here ? { conversationId: ctx.conversationId } : {}),
              notify: i.notify ?? 'always'
            },
            'model'
          )
          return text(
            `Created "${task.name}" (${describeSchedule(task.schedule, t)}). Next run: ${task.nextRunAt ? formatWhen(task.nextRunAt, t) : 'none'}. ` +
              'Tell the user in a few words; they can change it in 定时任务.'
          )
        } catch (e) {
          if (e instanceof SchedulerError) throw new Error(`${e.message} Local time now: ${localNow(t)}.`)
          throw e
        }
      }
    })
  ]
}
