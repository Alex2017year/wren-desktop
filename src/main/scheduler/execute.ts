import type { ChatMessage, ConfirmAnswer, ConfirmRequest, Conversation, Part, ScheduledTask, TaskRun } from '@shared/types'
import type { RunOutcome } from './scheduler'
import { formatWhen } from './schedule'

export interface ExecuteDeps {
  store: {
    getConversation(id: string): Promise<Conversation | undefined>
    saveConversation(c: Conversation): Promise<void>
    newConversation(init: Partial<Pick<Conversation, 'mode' | 'computerUse' | 'title'>>): Conversation
  }
  /** The runner for background runs. */
  runner: {
    send(id: string, parts: Part[], opts?: { confirm?: (req: ConfirmRequest) => Promise<ConfirmAnswer> }): Promise<ChatMessage[]>
    stop(id: string): void
    isRunning(id: string): boolean
  }
  /** True while the user is running something in that conversation (the window's runner). */
  busyElsewhere?: (conversationId: string) => boolean
  now?: () => number
}

/** What the model reads first on a scheduled run: nobody is watching, so nothing gets approved. */
export function runHeader(task: Pick<ScheduledTask, 'name'>, run: Pick<TaskRun, 'late' | 'manual' | 'dueAt'>, now: number): string {
  const when = run.manual ? '你在定时任务页点了“立即运行”' : run.late ? `本该 ${formatWhen(run.dueAt, now)} 运行，Wren 当时没开，现在补跑` : '按时自动运行'
  return (
    `[定时任务「${task.name}」· ${when}。用户现在可能不在电脑前：需要用户确认的操作（发送、提交、改动等）会被自动拒绝，` +
    `也不能操控电脑。遇到要用户决定或动手的地方，写清楚需要什么，然后结束。结果会用系统通知告诉用户，最后一段写成简短的结论。]`
  )
}

function textOf(m: ChatMessage): string {
  return m.parts
    .filter((p): p is Extract<Part, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
    .trim()
}

/** First lines of the final answer, for the notification and the run list. */
export function summarize(produced: ChatMessage[]): { error?: string; text: string } {
  for (const m of produced)
    for (const p of m.parts) if (p.type === 'notice' && p.level === 'error') return { error: p.text.replace(/^出错了：/, ''), text: '' }
  const last = [...produced].reverse().find((m) => m.role === 'assistant' && textOf(m))
  const text = last ? textOf(last).replace(/\s+/g, ' ').trim() : ''
  return { text: text.length > 300 ? `${text.slice(0, 299)}…` : text }
}

/**
 * Runs one scheduled task as a normal turn in a conversation: a new one per run, or the task's
 * own conversation when it continues one. Every approval is denied (nobody is there to answer).
 */
export async function executeTask(task: ScheduledTask, run: TaskRun, signal: AbortSignal, deps: ExecuteDeps): Promise<RunOutcome> {
  const now = deps.now?.() ?? Date.now()
  let conv = task.target === 'same' && task.conversationId ? await deps.store.getConversation(task.conversationId) : undefined
  if (conv && (deps.runner.isRunning(conv.id) || deps.busyElsewhere?.(conv.id)))
    return { status: 'skipped', conversationId: conv.id, summary: '这个对话正在用，这次跳过。' }
  if (!conv) {
    conv = deps.store.newConversation({
      mode: 'work',
      computerUse: false,
      title: task.target === 'same' ? `⏰ ${task.name}` : `⏰ ${task.name} · ${formatWhen(now, now)}`
    })
    await deps.store.saveConversation(conv)
  }
  if (signal.aborted) return { status: 'stopped', conversationId: conv.id, summary: '还没开始就停了。' }

  const denied: string[] = []
  const confirm = async (req: ConfirmRequest): Promise<ConfirmAnswer> => {
    denied.push(req.title)
    return 'deny'
  }
  const id = conv.id
  const onAbort = (): void => deps.runner.stop(id)
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const text = `${runHeader(task, run, now)}\n\n${task.prompt}`
    const produced = await deps.runner.send(id, [{ type: 'text', text }], { confirm })
    if (signal.aborted) return { status: 'stopped', conversationId: id, summary: '已停止。' }
    const s = summarize(produced)
    if (s.error) return { status: 'error', conversationId: id, summary: s.error }
    const skipped = denied.length ? `（有 ${denied.length} 步要你确认，已跳过：${[...new Set(denied)].slice(0, 3).join('、')}）` : ''
    return { status: 'ok', conversationId: id, summary: `${s.text || '完成了，没有文字回复。'}${skipped}` }
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}
