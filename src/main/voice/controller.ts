import type { ChatMessage, Conversation, Part, Settings, VoiceSettings, VoiceState } from '@shared/types'
import type { RunningApp } from '../computer/macHelper'
import { BUILTIN_BROWSER, BUILTIN_IM } from '../tools/registry'
import { describeIntent, isBrowser, matchInstant, mightSend, type InstantIntent } from './instant'
import { sttReady, transcribe as defaultTranscribe, type SttRequest } from './stt'
import type { PlannerResult } from './planner'
import { VOICE_APPROVAL_MS } from '../computer/voicePolicy'
import { randomUUID } from 'node:crypto'

/** Why a streaming plan stopped early. */
export type PlanStop = 'kill' | 'takeover' | 'cancel'

export interface PlanOptions {
  signal: AbortSignal
  /** The app that was in front before the voice bar opened: where the work happens. */
  target: string | null
  /** Stop the plan (Esc twice, or the user took the pointer back after a pointer action). */
  stop: (reason: PlanStop) => void
  say: (text: string) => void
  onTurn: (turn: number) => void
}

/** A voice conversation is reused for follow-ups spoken within this long, in the same mode. */
export const REUSE_WINDOW_MS = 3 * 60 * 1000
const MAX_AUDIO_BYTES = 25 * 1024 * 1024

export interface VoiceDeps {
  settings: () => Settings
  apiKey: () => string | null | undefined
  helper: { call<T = unknown>(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<T> }
  runner: {
    send(conversationId: string, parts: Part[]): Promise<ChatMessage[]>
    stop(conversationId: string): void
    isRunning(conversationId: string): boolean
  }
  store: {
    newConversation(init: Partial<Pick<Conversation, 'mode' | 'computerUse' | 'disabledPlugins' | 'title' | 'guide' | 'voice'>>): Conversation
    saveConversation(c: Conversation): Promise<void>
    getConversation(id: string): Promise<Conversation | null | undefined>
  }
  /** Shows where an instant click lands before it runs. */
  markAct?: (at: { x: number; y: number }, label: string) => Promise<void>
  /** Clears pointing marks (guide mode) when the bar closes. */
  clearMarks?: () => void
  /** Asks the user before a step that could send something. Resolves true on yes. */
  confirm: (title: string, detail: string) => Promise<boolean>
  /** A voice conversation was created or changed; the main window refreshes its list. */
  conversationChanged: (id: string) => void
  pushState: (s: VoiceState) => void
  transcribe?: (req: SttRequest) => Promise<string>
  now?: () => number
  /**
   * Drive mode's streaming planner (one command per line, each run as it is written). When absent,
   * drive requests go through the regular agent runner.
   */
  plan?: (text: string, o: PlanOptions) => Promise<PlannerResult>
  /** Asks to let Wren act on the Mac (once per few minutes of voice use). Falls back to `confirm`. */
  approve?: (title: string, detail: string) => Promise<boolean>
}

/**
 * Push-to-talk control of the Mac, after Freefall's design: what the user says is turned into text,
 * short commands ("往下滚", "按 cmd+t", "打开 Safari") run at once without a model, and anything
 * else goes to the agent in a voice conversation, either acting (drive) or only pointing (guide).
 */
export class VoiceController {
  private state: VoiceState
  private sttAbort: AbortController | null = null
  private lastScroll: { at: number; intent: Extract<InstantIntent, { kind: 'scroll' }> } | null = null
  private lastConv: { id: string; at: number; guide: boolean } | null = null
  private mode: VoiceSettings['mode']
  /** The app in front before the bar took focus. */
  private targetApp: string | null = null
  private planAbort: AbortController | null = null
  private approvedUntil = 0

  constructor(private deps: VoiceDeps) {
    this.mode = deps.settings().voice.mode
    this.state = this.idle()
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private idle(): VoiceState {
    return { phase: 'idle', mode: this.mode, sttReady: this.ready() }
  }

  private ready(): boolean {
    return sttReady(this.deps.settings().voice, this.deps.apiKey())
  }

  private set(patch: Partial<VoiceState>): void {
    this.state = { ...this.state, ...patch, mode: this.mode, sttReady: this.ready() }
    this.deps.pushState(this.state)
  }

  getState(): VoiceState {
    return { ...this.state, mode: this.mode, sttReady: this.ready() }
  }

  /** The bar opened: start listening. */
  begin(): void {
    this.state = { ...this.idle(), phase: 'listening', conversationId: this.state.conversationId }
    this.deps.pushState(this.state)
  }

  setMode(mode: VoiceSettings['mode']): void {
    this.mode = mode === 'guide' ? 'guide' : 'drive'
    this.set({})
  }

  /** Remember the app in front before the voice bar shows, so the work goes there and not to Wren. */
  setTargetApp(name: string | null): void {
    this.targetApp = name
  }

  /** Esc or 关闭: stop whatever is running and clear the marks. */
  cancel(): void {
    this.sttAbort?.abort()
    this.sttAbort = null
    this.planAbort?.abort('cancel')
    this.planAbort = null
    const id = this.state.conversationId
    if (id && this.deps.runner.isRunning(id)) this.deps.runner.stop(id)
    this.deps.clearMarks?.()
    this.state = { ...this.idle(), conversationId: id }
    this.deps.pushState(this.state)
  }

  /** Recorded audio from the bar. */
  async handleAudio(audio: Uint8Array, mimeType: string): Promise<void> {
    if (!audio.byteLength) return this.set({ phase: 'error', status: '没有录到声音，再试一次或直接打字。' })
    if (audio.byteLength > MAX_AUDIO_BYTES) return this.set({ phase: 'error', status: '这段录音太长了，请说短一点。' })
    if (!this.ready()) return this.set({ phase: 'error', status: '还没设置语音识别。请在设置的「语音操控」里填好接口，或直接打字。' })
    this.set({ phase: 'transcribing', status: '正在识别…', heard: undefined, reply: undefined })
    const ctrl = new AbortController()
    this.sttAbort = ctrl
    let heard: string
    try {
      heard = await (this.deps.transcribe ?? defaultTranscribe)({
        audio,
        mimeType,
        settings: this.deps.settings().voice,
        apiKey: this.deps.apiKey(),
        signal: ctrl.signal
      })
    } catch (err) {
      if (ctrl.signal.aborted) return
      return this.set({ phase: 'error', status: err instanceof Error ? err.message : String(err) })
    } finally {
      if (this.sttAbort === ctrl) this.sttAbort = null
    }
    if (ctrl.signal.aborted) return
    await this.handleText(heard)
  }

  /** Text from speech, or typed in the bar. */
  async handleText(raw: string): Promise<void> {
    const text = String(raw ?? '').trim()
    if (!text) return this.set({ phase: 'error', status: '没听清，再说一次？' })
    this.set({ heard: text, reply: undefined })

    // Instant commands act; guide mode only points, so it sends everything to the agent.
    if (this.mode === 'drive') {
      const app = await this.frontmostApp()
      const intent = matchInstant(text, { app, lastScrollAt: this.lastScroll?.at, now: this.now() })
      if (intent) return this.runInstant(intent)
    }
    return this.runAgent(text)
  }

  private async frontmostApp(): Promise<string | null> {
    if (this.targetApp) return this.targetApp
    try {
      const apps = await this.deps.helper.call<RunningApp[]>('apps', {}, 3000)
      return apps.find((a) => a.active)?.name ?? null
    } catch {
      return null
    }
  }

  private async runInstant(intent: InstantIntent): Promise<void> {
    let todo: Exclude<InstantIntent, { kind: 'repeat' }>
    if (intent.kind === 'repeat') {
      if (!this.lastScroll) return this.set({ phase: 'error', status: '没有可以重复的滚动。' })
      const base = this.lastScroll.intent
      todo = { ...base, amount: Math.max(1, Math.round(base.amount * intent.scale)) }
    } else todo = intent
    const label = describeIntent(todo)
    this.set({ phase: 'working', status: label })
    try {
      switch (todo.kind) {
        case 'scroll':
          await this.deps.helper.call('scroll', { direction: todo.direction, amount: todo.amount })
          this.lastScroll = { at: this.now(), intent: todo }
          break
        case 'key':
          if (todo.browserOnly && !isBrowser(await this.frontmostApp())) {
            return this.set({ phase: 'error', status: '这个快捷键只在浏览器里用，前台不是浏览器。' })
          }
          if (mightSend(todo.combo)) {
            const ok = await this.deps.confirm('按下回车？', `按 ${todo.combo} 可能会把输入框里的内容发出去。确定要按吗？`)
            if (!ok) return this.set({ phase: 'done', status: '没有按。' })
          }
          await this.deps.helper.call('key', { combo: todo.combo })
          break
        case 'click': {
          const at = await this.deps.helper.call<{ x: number; y: number }>('cursor', {})
          await this.deps.markAct?.(at, label)
          await this.deps.helper.call('click', { x: at.x, y: at.y, button: todo.button, count: todo.count })
          break
        }
        case 'type':
          await this.deps.helper.call('type', { text: todo.text }, 120000)
          break
        case 'open':
          await this.deps.helper.call('open_app', { app: todo.app })
          break
      }
    } catch (err) {
      return this.set({ phase: 'error', status: `${label}没成功：${err instanceof Error ? err.message : String(err)}` })
    }
    this.set({ phase: 'done', status: `${label}，完成` })
  }

  private async voiceConversation(guide: boolean): Promise<Conversation> {
    const last = this.lastConv
    if (last && last.guide === guide && this.now() - last.at <= REUSE_WINDOW_MS) {
      const c = await this.deps.store.getConversation(last.id)
      if (c && !this.deps.runner.isRunning(c.id)) return c
    }
    const c = this.deps.store.newConversation({
      title: guide ? '语音指引' : '语音操控',
      mode: 'work',
      computerUse: true,
      guide,
      voice: true,
      // Guide mode only looks and points, so the tools that act elsewhere are off.
      disabledPlugins: guide ? [BUILTIN_BROWSER, BUILTIN_IM] : []
    })
    await this.deps.store.saveConversation(c)
    return c
  }

  private async runAgent(text: string): Promise<void> {
    const guide = this.mode === 'guide'
    if (!guide && this.deps.plan) return this.runPlan(text)
    const conv = await this.voiceConversation(guide)
    this.lastConv = { id: conv.id, at: this.now(), guide }
    this.set({ phase: 'working', status: guide ? '正在看你的屏幕…' : '正在处理…', conversationId: conv.id })
    this.deps.conversationChanged(conv.id)
    let added: ChatMessage[]
    try {
      added = await this.deps.runner.send(conv.id, [{ type: 'text', text }])
    } catch (err) {
      this.deps.conversationChanged(conv.id)
      return this.set({ phase: 'error', status: err instanceof Error ? err.message : String(err) })
    }
    this.lastConv = { id: conv.id, at: this.now(), guide }
    this.deps.conversationChanged(conv.id)
    const notice = lastNotice(added)
    if (notice?.level === 'error') return this.set({ phase: 'error', status: notice.text, reply: undefined })
    const reply = lastAssistantText(added) || notice?.text
    this.set({ phase: 'done', status: undefined, reply: reply || '完成了。' })
  }

  /** Drive mode with the streaming planner: lines run while the model writes them. */
  private async runPlan(text: string): Promise<void> {
    if (!(this.now() < this.approvedUntil)) {
      const ok = await (this.deps.approve ?? this.deps.confirm)(
        '让 Wren 操作你的 Mac？',
        `Wren 会照你说的「${text.slice(0, 60)}」去点、输入和按键，尽量在后台进行，不动你的鼠标。连按两次 Esc 随时停止。接下来 3 分钟内的语音命令不再询问。`
      )
      if (!ok) return this.set({ phase: 'done', status: '没有操作。' })
    }
    this.approvedUntil = this.now() + VOICE_APPROVAL_MS

    const conv = await this.voiceConversation(false)
    this.lastConv = { id: conv.id, at: this.now(), guide: false }
    this.set({ phase: 'working', status: '正在看屏幕…', heard: text, reply: undefined, conversationId: conv.id })
    this.deps.conversationChanged(conv.id)

    const ctrl = new AbortController()
    this.planAbort = ctrl
    let result: PlannerResult | null = null
    let stopped: string | null = null
    let error: string | null = null
    try {
      result = await this.deps.plan!(text, {
        signal: ctrl.signal,
        target: this.targetApp,
        stop: (reason) => ctrl.abort(reason),
        say: (s) => this.set({ status: s }),
        onTurn: (n) => {
          if (n > 1) this.set({ status: `第 ${n} 轮：看结果，接着做…` })
        }
      })
    } catch (err) {
      if (ctrl.signal.aborted) stopped = STOP_TEXT[(ctrl.signal.reason as PlanStop) ?? 'cancel'] ?? STOP_TEXT.cancel
      else error = err instanceof Error ? err.message : String(err)
    } finally {
      if (this.planAbort === ctrl) this.planAbort = null
    }
    this.approvedUntil = this.now() + VOICE_APPROVAL_MS
    this.lastConv = { id: conv.id, at: this.now(), guide: false }

    const saved = await this.deps.store.getConversation(conv.id)
    if (saved) {
      saved.messages.push(...planMessages(text, result, stopped ?? (error ? `出错了：${error}` : null)))
      await this.deps.store.saveConversation(saved)
      this.deps.conversationChanged(conv.id)
    }
    if (error) return this.set({ phase: 'error', status: error })
    if (stopped) return this.set({ phase: 'done', status: stopped, reply: undefined })
    this.set({ phase: 'done', status: undefined, reply: result?.summary || '完成了。' })
  }
}

/** Messages Wren adds to the voice conversation for one streamed plan. */
export function planMessages(text: string, result: PlannerResult | null, stopped: string | null): ChatMessage[] {
  const now = Date.now()
  const parts: Part[] = []
  if (result?.summary) parts.push({ type: 'text', text: result.summary })
  if (result?.log.length) parts.push({ type: 'notice', level: 'info', text: `执行了 ${result.log.length} 步：\n${result.log.join('\n')}` })
  if (stopped) parts.push({ type: 'notice', level: 'warning', text: stopped })
  return [
    { id: randomUUID(), role: 'user', createdAt: now, parts: [{ type: 'text', text }] },
    { id: randomUUID(), role: 'assistant', createdAt: now, parts: parts.length ? parts : [{ type: 'text', text: '完成了。' }] }
  ]
}

const STOP_TEXT: Record<PlanStop, string> = {
  kill: '已停止（连按了两次 Esc）。',
  takeover: '你动了鼠标或键盘，Wren 停下了。',
  cancel: '已停止。'
}

/** The text of the last assistant message, trimmed for the bar. */
export function lastAssistantText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== 'assistant') continue
    const t = m.parts
      .filter((p): p is Extract<Part, { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
      .trim()
    if (t) return t.length > 600 ? `${t.slice(0, 600)}…` : t
  }
  return ''
}

/** The last notice the run added (an error, a stop, the step limit), if any. */
export function lastNotice(messages: ChatMessage[]): Extract<Part, { type: 'notice' }> | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const n = messages[i].parts.find((p): p is Extract<Part, { type: 'notice' }> => p.type === 'notice')
    if (n) return n
    if (messages[i].role === 'assistant' && messages[i].parts.some((p) => p.type === 'text')) return null
  }
  return null
}
