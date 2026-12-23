import { useEffect, useState } from 'react'
import type { BackgroundSettings, ScheduledTask, SchedulerView, TaskInput, TaskNotify, TaskRun, TaskSchedule } from '@shared/types'
import { IconClock, IconPlus, IconX } from './icons'

const clean = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const pad = (n: number): string => String(n).padStart(2, '0')
const DAY = ['日', '一', '二', '三', '四', '五', '六']
/** Monday first. */
const WEEK = [1, 2, 3, 4, 5, 6, 0]

// The same wording as the main process (scheduler/schedule.ts), kept here so the page needs no IPC to draw.
export function when(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const t = new Date(now)
  const start = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime()
  const day = 86_400_000
  if (ms >= start && ms < start + day) return `今天 ${hm}`
  if (ms >= start + day && ms < start + 2 * day) return `明天 ${hm}`
  if (ms >= start - day && ms < start) return `昨天 ${hm}`
  return `${d.getFullYear() !== t.getFullYear() ? `${d.getFullYear()}年` : ''}${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
}

export function describe(s: TaskSchedule, now = Date.now()): string {
  if (s.kind === 'once') return `${when(s.at, now)} 一次`
  if (s.kind === 'interval') {
    const m = s.minutes
    if (m % 1440 === 0) return `每 ${m / 1440} 天`
    if (m % 60 === 0) return m === 60 ? '每小时' : `每 ${m / 60} 小时`
    return `每 ${m} 分钟`
  }
  const days = [...new Set(s.days ?? [])].sort()
  if (!days.length || days.length === 7) return `每天 ${s.time}`
  if (days.join() === '1,2,3,4,5') return `工作日 ${s.time}`
  if (days.join() === '0,6') return `周末 ${s.time}`
  return `每周${WEEK.filter((d) => days.includes(d)).map((d) => DAY[d]).join('、')} ${s.time}`
}

const STATUS: Record<TaskRun['status'], string> = {
  running: '运行中',
  ok: '完成',
  error: '出错',
  skipped: '跳过',
  missed: '错过',
  stopped: '已停止'
}

/** The subset of window.wren.scheduler the page needs; tests pass their own. */
export type SchedulerApi = Pick<Window['wren']['scheduler'], 'get' | 'create' | 'update' | 'setEnabled' | 'remove' | 'runNow' | 'stop' | 'onChanged'>

type Sel = { kind: 'task'; id: string } | { kind: 'new' } | { kind: 'edit'; id: string } | { kind: 'runs' }

/**
 * 定时任务: work Wren does by itself at set times. Make, see, change, pause and delete tasks; each
 * run is a conversation you can open, and the result comes as a system notification.
 */
export function SchedulerPage(props: {
  background: BackgroundSettings
  onBackground: (s: Partial<BackgroundSettings>) => Promise<void>
  onClose: () => void
  onOpenConversation: (id: string) => void
  /** Open straight on the new-task form. */
  initial?: 'new'
  api?: SchedulerApi
}): React.JSX.Element {
  const api = props.api ?? window.wren.scheduler
  const [view, setView] = useState<SchedulerView | null>(null)
  const [sel, setSel] = useState<Sel>(props.initial === 'new' ? { kind: 'new' } : { kind: 'runs' })
  const [err, setErr] = useState('')
  const [, tick] = useState(0)

  useEffect(() => {
    void api.get().then(
      (v) => {
        setView(v)
        // Open on the first task when there is one.
        if (props.initial !== 'new' && v.tasks[0]) setSel((s) => (s.kind === 'runs' ? { kind: 'task', id: v.tasks[0].id } : s))
        if (props.initial !== 'new' && !v.tasks.length) setSel({ kind: 'new' })
      },
      (e) => setErr(clean(e))
    )
    const off = api.onChanged(setView)
    // "今天 09:00" and the next-run times move on; redraw each minute.
    const t = setInterval(() => tick((n) => n + 1), 30_000)
    return () => {
      off()
      clearInterval(t)
    }
  }, [api, props.initial])

  const run = async (f: () => Promise<SchedulerView>): Promise<SchedulerView | null> => {
    setErr('')
    try {
      const v = await f()
      setView(v)
      return v
    } catch (e) {
      setErr(clean(e))
      return null
    }
  }

  const tasks = view?.tasks ?? []
  const now = Date.now()
  const selected = sel.kind === 'task' || sel.kind === 'edit' ? tasks.find((t) => t.id === sel.id) : undefined
  const canLogin = view?.platform === 'darwin' || view?.platform === 'win32'

  return (
    <div className="modal-back" onMouseDown={props.onClose}>
      <div className="page-modal scheduler-page" onMouseDown={(e) => e.stopPropagation()}>
        <div className="page-side">
          <div className="page-title">
            <IconClock size={16} /> 定时任务
          </div>
          <p className="muted small">到点 Wren 自己去做，窗口关着也照常运行，做完用系统通知告诉你。</p>
          {tasks.map((t) => (
            <button
              key={t.id}
              className={`page-item task-item ${selected?.id === t.id ? 'sel' : ''} ${t.enabled ? '' : 'dim'}`}
              onClick={() => setSel({ kind: 'task', id: t.id })}
            >
              <span className="page-item-name">{t.name}</span>
              <span className="muted small">
                {view?.runningTaskId === t.id
                  ? '运行中'
                  : t.enabled && t.nextRunAt
                    ? when(t.nextRunAt, now)
                    : t.enabled
                      ? ''
                      : t.schedule.kind === 'once' && view?.runs.some((r) => r.taskId === t.id && !r.manual && r.status !== 'running')
                        ? '已跑完'
                        : '已停'}
              </span>
            </button>
          ))}
          <button className={`page-item add ${sel.kind === 'new' ? 'sel' : ''}`} onClick={() => setSel({ kind: 'new' })}>
            <IconPlus size={15} /> <span className="page-item-name">新建任务</span>
          </button>
          <button className={`page-item ${sel.kind === 'runs' ? 'sel' : ''}`} onClick={() => setSel({ kind: 'runs' })}>
            <span className="page-item-name">运行记录</span>
            <span className="muted small">{view?.runs.length ?? 0}</span>
          </button>
          <div className="mem-switches">
            <label className="switch">
              <input type="checkbox" checked={props.background.keepRunning} onChange={(e) => void props.onBackground({ keepRunning: e.target.checked })} />
              <span />
              关掉窗口后在后台运行
            </label>
            {canLogin && (
              <label className={`switch ${props.background.keepRunning ? '' : 'dim'}`}>
                <input
                  type="checkbox"
                  checked={props.background.openAtLogin}
                  disabled={!props.background.keepRunning}
                  onChange={(e) => void props.onBackground({ openAtLogin: e.target.checked })}
                />
                <span />
                登录时在后台启动
              </label>
            )}
            <p className="muted small">
              {props.background.keepRunning
                ? `关窗只是隐藏，Wren 留在${view?.platform === 'darwin' ? '菜单栏' : '托盘'}里；在那里选“退出 Wren”才会完全退出。`
                : '关着：关掉窗口就退出，定时任务只在 Wren 开着时运行。'}
              完全退出期间错过的任务，12 小时内重新打开会补跑一次。
            </p>
            {view && !view.notificationsSupported && <p className="small warn-text">这台电脑上系统通知用不了，结果只记在运行记录里。</p>}
          </div>
        </div>
        <div className="page-main">
          <button className="icon page-close" onClick={props.onClose} title="关闭">
            <IconX />
          </button>
          {err && <div className="detail-error">{err}</div>}
          {!view ? (
            <p className="muted">读取中…</p>
          ) : sel.kind === 'new' ? (
            <TaskEditor
              key="new"
              onCancel={() => setSel(tasks[0] ? { kind: 'task', id: tasks[0].id } : { kind: 'runs' })}
              onSave={async (input) => {
                const before = new Set(tasks.map((t) => t.id))
                const v = await run(() => api.create(input))
                const made = v?.tasks.find((t) => !before.has(t.id))
                if (made) setSel({ kind: 'task', id: made.id })
                return !!v
              }}
            />
          ) : sel.kind === 'edit' && selected ? (
            <TaskEditor
              key={selected.id}
              task={selected}
              onCancel={() => setSel({ kind: 'task', id: selected.id })}
              onSave={async (input) => {
                const v = await run(() => api.update(selected.id, input))
                if (v) setSel({ kind: 'task', id: selected.id })
                return !!v
              }}
            />
          ) : selected ? (
            <TaskDetail
              task={selected}
              running={view.runningTaskId === selected.id}
              runs={view.runs.filter((r) => r.taskId === selected.id)}
              onEdit={() => setSel({ kind: 'edit', id: selected.id })}
              onToggle={(on) => void run(() => api.setEnabled(selected.id, on))}
              onRunNow={() => void run(() => api.runNow(selected.id))}
              onStop={() => void run(() => api.stop(selected.id))}
              onDelete={() => {
                if (!confirm(`删除定时任务“${selected.name}”？已经跑过的对话会留着。`)) return
                void run(() => api.remove(selected.id)).then((v) => v && setSel(v.tasks[0] ? { kind: 'task', id: v.tasks[0].id } : { kind: 'new' }))
              }}
              onOpenConversation={props.onOpenConversation}
            />
          ) : (
            <div className="detail">
              <h2>运行记录</h2>
              <p className="muted small">最近的运行，最新的在上面。点“打开对话”看 Wren 每次具体做了什么。</p>
              <Runs runs={view.runs} showTask onOpenConversation={props.onOpenConversation} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function TaskDetail(props: {
  task: ScheduledTask
  running: boolean
  runs: TaskRun[]
  onEdit: () => void
  onToggle: (on: boolean) => void
  onRunNow: () => void
  onStop: () => void
  onDelete: () => void
  onOpenConversation: (id: string) => void
}): React.JSX.Element {
  const t = props.task
  const now = Date.now()
  const doneOnce = t.schedule.kind === 'once' && !t.enabled && props.runs.some((r) => !r.manual && r.status !== 'running')
  return (
    <div className="detail task-detail">
      <h2>{t.name}</h2>
      <div className="task-facts">
        <span>{describe(t.schedule, now)}</span>
        <span className="muted">
          {props.running
            ? '正在运行'
            : t.enabled && t.nextRunAt
              ? `下一次：${when(t.nextRunAt, now)}`
              : doneOnce
                ? '已经跑过了'
                : '已停用'}
        </span>
        <span className="muted">{t.target === 'same' ? '接在同一个对话里' : '每次一个新对话'}</span>
        <span className="muted">{t.notify === 'always' ? '每次都通知' : t.notify === 'failure' ? '只在出问题时通知' : '不通知'}</span>
        {t.source === 'model' && <span className="muted">在对话里让 Wren 建的</span>}
      </div>
      <div className="task-prompt">{t.prompt}</div>
      <div className="form-actions">
        <label className="switch">
          <input type="checkbox" checked={t.enabled} onChange={(e) => props.onToggle(e.target.checked)} />
          <span />
          {t.enabled ? '启用中' : '已停用'}
        </label>
        <span className="spacer" />
        {props.running ? (
          <button className="btn stop" onClick={props.onStop}>
            停止
          </button>
        ) : (
          <button className="btn" onClick={props.onRunNow}>
            立即运行
          </button>
        )}
        <button className="btn" onClick={props.onEdit}>
          编辑
        </button>
        <button className="btn danger" onClick={props.onDelete}>
          删除
        </button>
      </div>
      {t.target === 'same' && t.conversationId && (
        <p className="small">
          <button className="link" onClick={() => props.onOpenConversation(t.conversationId!)}>
            打开这个任务的对话
          </button>
        </p>
      )}
      <h3>运行记录</h3>
      <Runs runs={props.runs} onOpenConversation={props.onOpenConversation} />
    </div>
  )
}

function Runs(props: { runs: TaskRun[]; showTask?: boolean; onOpenConversation: (id: string) => void }): React.JSX.Element {
  if (!props.runs.length) return <div className="mem-empty muted">还没有运行过。</div>
  const now = Date.now()
  return (
    <div className="runs">
      {props.runs.map((r) => (
        <div key={r.id} className={`run-row ${r.status}`}>
          <span className={`run-status ${r.status}`}>{STATUS[r.status]}</span>
          <div className="run-body">
            <div className="run-head">
              {props.showTask && <b>{r.taskName}</b>}
              <span className="muted small">
                {when(r.startedAt, now)}
                {r.manual ? ' · 手动' : r.late ? ' · 补跑' : ''}
              </span>
              {r.conversationId && (
                <button className="link small" onClick={() => props.onOpenConversation(r.conversationId!)}>
                  打开对话
                </button>
              )}
            </div>
            {r.summary && <div className="run-summary">{r.summary}</div>}
          </div>
        </div>
      ))}
    </div>
  )
}

function toLocalInput(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function TaskEditor(props: { task?: ScheduledTask; onSave: (input: TaskInput) => Promise<boolean>; onCancel: () => void }): React.JSX.Element {
  const t = props.task
  const s = t?.schedule
  const [name, setName] = useState(t?.name ?? '')
  const [prompt, setPrompt] = useState(t?.prompt ?? '')
  const [kind, setKind] = useState<TaskSchedule['kind']>(s?.kind ?? 'daily')
  const [time, setTime] = useState(s?.kind === 'daily' ? s.time : '09:00')
  const [days, setDays] = useState<number[]>(s?.kind === 'daily' ? (s.days ?? []) : [])
  const [every, setEvery] = useState(s?.kind === 'interval' ? (s.minutes % 60 === 0 ? s.minutes / 60 : s.minutes) : 1)
  const [unit, setUnit] = useState<'min' | 'hour'>(s?.kind === 'interval' && s.minutes % 60 !== 0 ? 'min' : 'hour')
  const [at, setAt] = useState(toLocalInput(s?.kind === 'once' ? s.at : Date.now() + 3_600_000))
  const [target, setTarget] = useState<'new' | 'same'>(t?.target ?? 'new')
  const [notify, setNotify] = useState<TaskNotify>(t?.notify ?? 'always')
  const [busy, setBusy] = useState(false)

  const schedule = (): TaskSchedule =>
    kind === 'daily'
      ? { kind, time, ...(days.length && days.length < 7 ? { days } : {}) }
      : kind === 'interval'
        ? { kind, minutes: Math.round(Number(every) * (unit === 'hour' ? 60 : 1)) }
        : { kind, at: new Date(at).getTime() }
  const toggleDay = (d: number): void => setDays((xs) => (xs.includes(d) ? xs.filter((x) => x !== d) : [...xs, d].sort()))
  const preset = (xs: number[]): void => setDays(xs)

  return (
    <div className="detail">
      <h2>{t ? '编辑定时任务' : '新建定时任务'}</h2>
      <div className="form task-form">
        <label>
          名称
          <input value={name} maxLength={80} placeholder="例如：每日早报" onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          每次要做什么
          <textarea
            className="task-prompt-input"
            rows={5}
            value={prompt}
            placeholder={'像发消息一样写清楚，到时间 Wren 会照着做。例如：\n看一下 Hacker News 和 36氪首页，挑 5 条和 AI、支付相关的新闻，每条一句话总结，附上链接。'}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </label>
        <div className="form-label">什么时候</div>
        <div className="seg">
          <button className={kind === 'daily' ? 'on' : ''} onClick={() => setKind('daily')}>
            每天
          </button>
          <button className={kind === 'interval' ? 'on' : ''} onClick={() => setKind('interval')}>
            每隔
          </button>
          <button className={kind === 'once' ? 'on' : ''} onClick={() => setKind('once')}>
            一次
          </button>
        </div>
        {kind === 'daily' && (
          <div className="sched-row">
            <input type="time" className="sched-time" value={time} onChange={(e) => setTime(e.target.value)} />
            <div className="day-chips">
              {WEEK.map((d) => (
                <button key={d} className={`chip ${days.includes(d) ? 'on' : ''}`} onClick={() => toggleDay(d)}>
                  {DAY[d]}
                </button>
              ))}
            </div>
            <span className="muted small">
              <button className="link" onClick={() => preset([])}>
                每天
              </button>
              {' · '}
              <button className="link" onClick={() => preset([1, 2, 3, 4, 5])}>
                工作日
              </button>
            </span>
          </div>
        )}
        {kind === 'interval' && (
          <div className="sched-row">
            <span>每</span>
            <input
              type="number"
              className="sched-num"
              min={1}
              value={every}
              onChange={(e) => setEvery(Number(e.target.value))}
            />
            <select className="mem-kind" value={unit} onChange={(e) => setUnit(e.target.value as 'min' | 'hour')}>
              <option value="min">分钟</option>
              <option value="hour">小时</option>
            </select>
            <span className="muted small">最短 5 分钟。每次都会调用模型，太频繁会多花钱。</span>
          </div>
        )}
        {kind === 'once' && (
          <div className="sched-row">
            <input type="datetime-local" className="sched-at" value={at} onChange={(e) => setAt(e.target.value)} />
          </div>
        )}
        <div className="muted small sched-preview">{describe(schedule())}</div>
        <div className="form-row">
          <label>
            结果放在
            <select className="mem-kind" value={target} onChange={(e) => setTarget(e.target.value as 'new' | 'same')}>
              <option value="new">每次一个新对话</option>
              <option value="same">接在同一个对话里（能看到上次的结果）</option>
            </select>
          </label>
          <label>
            通知
            <select className="mem-kind" value={notify} onChange={(e) => setNotify(e.target.value as TaskNotify)}>
              <option value="always">每次做完都通知</option>
              <option value="failure">只在出错或错过时通知</option>
              <option value="never">不通知</option>
            </select>
          </label>
        </div>
        <p className="muted small">
          定时运行时没人在旁边：Wren 不会操控电脑，需要你确认的操作（发送、提交等）一律跳过，并在结果里写明。
        </p>
        <div className="form-actions">
          <button
            className="btn primary"
            disabled={busy || !name.trim() || !prompt.trim()}
            onClick={() => {
              setBusy(true)
              void props
                .onSave({ name, prompt, schedule: schedule(), target, notify, ...(t ? {} : { enabled: true }) })
                .finally(() => setBusy(false))
            }}
          >
            {t ? '保存' : '创建'}
          </button>
          <button className="btn" onClick={props.onCancel}>
            取消
          </button>
        </div>
      </div>
    </div>
  )
}
