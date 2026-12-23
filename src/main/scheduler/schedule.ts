import type { TaskSchedule } from '@shared/types'

/** Shortest repeat Wren accepts: every run is a model call, and they cost money. */
export const MIN_INTERVAL_MINUTES = 5
export const MAX_INTERVAL_MINUTES = 7 * 24 * 60
const MINUTE = 60_000

const DAY_ZH = ['日', '一', '二', '三', '四', '五', '六']

function parseTime(time: string): { h: number; m: number } | null {
  const r = /^(\d{1,2}):(\d{2})$/.exec(time.trim())
  if (!r) return null
  const h = Number(r[1])
  const m = Number(r[2])
  return h < 24 && m < 60 ? { h, m } : null
}

function normDays(days?: number[]): number[] {
  return [...new Set((days ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
}

/** A reason the schedule can't be used, in Chinese, or null when it is fine. */
export function scheduleError(s: TaskSchedule, now = Date.now()): string | null {
  if (!s || typeof s !== 'object') return '没有设置时间。'
  if (s.kind === 'once') {
    if (!Number.isFinite(s.at)) return '一次性任务要选一个时间。'
    // A minute of slack: a time picked "now" still counts.
    if (s.at < now - MINUTE) return '这个时间已经过去了。'
    return null
  }
  if (s.kind === 'daily') {
    if (!parseTime(s.time)) return '时间要写成 09:00 这样。'
    if ((s.days ?? []).some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return '星期只能是周日到周六。'
    return null
  }
  if (s.kind === 'interval') {
    if (!Number.isFinite(s.minutes)) return '要写每隔多少分钟。'
    if (s.minutes < MIN_INTERVAL_MINUTES) return `最短每 ${MIN_INTERVAL_MINUTES} 分钟一次。`
    if (s.minutes > MAX_INTERVAL_MINUTES) return '最长每 7 天一次；更久的用“每天”或“一次”。'
    return null
  }
  return '不认识的时间类型。'
}

/** Cleans a schedule from the page or the model: sorted unique days, whole minutes, padded time. */
export function normalizeSchedule(s: TaskSchedule): TaskSchedule {
  if (s.kind === 'once') return { kind: 'once', at: Math.round(s.at) }
  if (s.kind === 'interval') return { kind: 'interval', minutes: Math.round(s.minutes) }
  const t = parseTime(s.time)
  const time = t ? `${String(t.h).padStart(2, '0')}:${String(t.m).padStart(2, '0')}` : s.time
  const days = normDays(s.days)
  return days.length && days.length < 7 ? { kind: 'daily', time, days } : { kind: 'daily', time }
}

/**
 * The first time strictly after `after` that the schedule is due, or null if never again.
 * `anchor` lines up interval tasks (their first slot is anchor + interval); daily times are local.
 */
export function nextRun(s: TaskSchedule, after: number, anchor = after): number | null {
  if (s.kind === 'once') return s.at > after ? s.at : null
  if (s.kind === 'interval') {
    const step = Math.max(MIN_INTERVAL_MINUTES, s.minutes) * MINUTE
    if (anchor > after) return anchor
    const n = Math.floor((after - anchor) / step) + 1
    return anchor + n * step
  }
  const t = parseTime(s.time)
  if (!t) return null
  const days = normDays(s.days)
  const base = new Date(after)
  // Eight days covers every weekday plus today; setHours handles daylight-saving shifts.
  for (let i = 0; i <= 8; i++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i, t.h, t.m, 0, 0)
    if (d.getTime() <= after) continue
    if (days.length && !days.includes(d.getDay())) continue
    return d.getTime()
  }
  return null
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** "12月24日 09:00", with "今天" / "明天" when close. */
export function formatWhen(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const today = new Date(now)
  const startToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  const day = 86_400_000
  if (ms >= startToday && ms < startToday + day) return `今天 ${hm}`
  if (ms >= startToday + day && ms < startToday + 2 * day) return `明天 ${hm}`
  if (ms >= startToday - day && ms < startToday) return `昨天 ${hm}`
  const y = d.getFullYear() !== today.getFullYear() ? `${d.getFullYear()}年` : ''
  return `${y}${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
}

/** How the schedule reads to a person: "工作日 09:00", "每 30 分钟", "12月24日 09:00 一次". */
export function describeSchedule(s: TaskSchedule, now = Date.now()): string {
  if (s.kind === 'once') return `${formatWhen(s.at, now)} 一次`
  if (s.kind === 'interval') {
    const m = s.minutes
    if (m % 1440 === 0) return `每 ${m / 1440} 天`
    if (m % 60 === 0) return m === 60 ? '每小时' : `每 ${m / 60} 小时`
    return `每 ${m} 分钟`
  }
  const days = normDays(s.days)
  if (!days.length || days.length === 7) return `每天 ${s.time}`
  if (days.join() === '1,2,3,4,5') return `工作日 ${s.time}`
  if (days.join() === '0,6') return `周末 ${s.time}`
  // Monday first, the way calendars here read.
  const order = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
  return `每周${order.map((d) => DAY_ZH[d]).join('、')} ${s.time}`
}
