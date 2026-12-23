import { randomUUID } from 'node:crypto'
import type { AgentEvent, ChatMessage, ConfirmAnswer, ConfirmRequest, ContextUsage, Conversation, Part, Settings, ToolResultContent } from '@shared/types'
import { COMPUTER_MEMBERS, describeMember, type ComputerMember } from '../computer/driver'
import type { ComputerPort, InterruptReason } from '../computer/runtime'

/** Guide mode only looks: these computer actions are allowed, everything else is refused. */
export const GUIDE_MEMBERS = new Set<string>(['screenshot', 'zoom', 'cursor_position', 'wait'])
export const GUIDE_REFUSAL =
  'Guide mode: you must not click, type, scroll or press keys. Show the user where to act with screen_point and tell them what to do.'
import { toolInputSchema, ToolDeclined, type ToolContext, type ToolSpec } from '../tools/types'
import { systemPrompt } from './systemPrompt'
import { pruneOldScreenshots } from './history'
import {
  buildCompaction,
  compactionSettings,
  contextView,
  contextWindowFor,
  fixedTokens,
  isContextOverflow,
  measureContext,
  MANUAL_KEEP_RATIO,
  type CompactionPart
} from './compaction'

/** Computer actions that look but do not change the screen; no screenshot is added after them. */
const LOOK_MEMBERS = new Set<string>(['screenshot', 'zoom', 'cursor_position'])
/** Screenshots kept in each request (older ones become a short note). */
export const KEEP_SCREENSHOTS = 3
/** Pause after the last action before the automatic screenshot, so the screen has redrawn. */
export const SETTLE_MS = 300
import {
  asComputerCall,
  NOT_EXECUTED_AFTER_FAILURE,
  NOT_EXECUTED_INTERRUPTED,
  type Provider,
  type ToolDecl
} from './providers/types'

export interface ConversationStore {
  getConversation(id: string): Promise<Conversation | undefined>
  saveConversation(c: Conversation): Promise<void>
  getSettings(): Settings
}

export interface RunnerDeps {
  store: ConversationStore
  /** The conversation lets the factory tune per conversation (e.g. lighter thinking for voice). */
  provider: (settings: Settings, conv?: Conversation) => Provider
  tools: (conv: Conversation) => ToolSpec[]
  computer: ComputerPort
  emit: (e: AgentEvent) => void
  platform?: string
  /** System prompt for a conversation (default: the built-in one). Read once per user message. */
  system?: (conv: Conversation) => string | Promise<string>
  /** How tools ask the user to approve something (default: approve nothing). */
  confirm?: (req: ConfirmRequest) => Promise<ConfirmAnswer>
  /**
   * After a batch of computer actions, attach a fresh screenshot to the last result (default on),
   * so the model sees what its actions did without spending a turn asking for it.
   */
  autoScreenshot?: boolean
  /** Screenshots kept per request (default KEEP_SCREENSHOTS). */
  keepScreenshots?: number
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

export interface SendOptions {
  /** Overrides deps.confirm for this run. */
  confirm?: (req: ConfirmRequest) => Promise<ConfirmAnswer>
}

type ToolCall = Extract<Part, { type: 'tool_call' }>

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The error as the person should read it: a missing or wrong key gets a plain hint. */
function friendlyError(e: unknown): string {
  const text = errorText(e)
  const status = (e as { status?: number } | null)?.status
  if (/Could not resolve authentication method|apiKey|API key/i.test(text) && !status) return '还没有填 API Key。打开设置（⌘,）填好后再试。'
  if (status === 401) return 'API Key 不对或已失效（401）。打开设置（⌘,）检查一下。'
  return text
}

export class AgentRunner {
  private running = new Map<string, AbortController>()

  constructor(private deps: RunnerDeps) {}

  runningIds(): string[] {
    return [...this.running.keys()]
  }

  isRunning(conversationId: string): boolean {
    return this.running.has(conversationId)
  }

  stop(conversationId: string): void {
    this.running.get(conversationId)?.abort('user')
  }

  /** Append a user message and run the model/tool loop until the model ends its turn. */
  async send(conversationId: string, userParts: Part[], opts: SendOptions = {}): Promise<ChatMessage[]> {
    if (this.running.has(conversationId)) throw new Error('This conversation is already running.')
    const conv = await this.deps.store.getConversation(conversationId)
    if (!conv) throw new Error('Conversation not found')
    const ctrl = new AbortController()
    this.running.set(conversationId, ctrl)
    let interrupt: InterruptReason | 'user' | null = null
    const { emit } = this.deps
    const settings = this.deps.store.getSettings()

    const produced: ChatMessage[] = []
    const commit = async (m: ChatMessage): Promise<void> => {
      produced.push(m)
      conv.messages.push(m)
      conv.updatedAt = Date.now()
      await this.deps.store.saveConversation(conv)
      emit({ conversationId, committed: m })
    }
    const notice = (level: 'info' | 'warning' | 'error', text: string): ChatMessage => ({
      id: randomUUID(),
      role: 'assistant',
      parts: [{ type: 'notice', level, text }],
      createdAt: Date.now()
    })

    this.deps.computer.beginTurn((r) => {
      interrupt = r
      ctrl.abort(r)
    })
    ctrl.signal.addEventListener('abort', () => {
      if (!interrupt) interrupt = 'user'
    })

    try {
      await this.repairDangling(conv, commit)
      if (conv.title === '新对话') {
        const first = userParts.find((p) => p.type === 'text') as { text: string } | undefined
        if (first?.text.trim()) conv.title = first.text.trim().replace(/\s+/g, ' ').slice(0, 30)
      }
      await commit({ id: randomUUID(), role: 'user', parts: userParts, createdAt: Date.now() })

      const provider = this.deps.provider(settings, conv)
      const { tools, decls, system, computerOn } = await this.prepare(conv)
      const byName = new Map(tools.map((t) => [t.name, t]))
      const confirm = opts.confirm ?? this.deps.confirm ?? (async () => 'deny' as const)
      const comp = compactionSettings(settings)
      const window = contextWindowFor(settings, provider.model)
      const fixed = fixedTokens(system, decls, computerOn)
      let autoFailed = false

      for (let step = 1; step <= settings.maxSteps; step++) {
        if (ctrl.signal.aborted) break
        emit({ conversationId, state: { status: 'running', step } })
        // Near the window: summarize the earlier messages before sending.
        if (comp.auto && !autoFailed && measureContext(conv.messages, fixed, this.prune).tokens >= (window * comp.threshold) / 100) {
          try {
            await this.compactInPlace(conv, provider, { trigger: 'auto', window, fixed, signal: ctrl.signal, step })
          } catch (e) {
            if (ctrl.signal.aborted) throw e
            autoFailed = true
            await commit(notice('warning', `自动压缩上下文没有成功：${friendlyError(e)}。先按原样继续。`))
          }
        }
        const draftId = randomUUID()
        const turn = (): ReturnType<Provider['runTurn']> =>
          provider.runTurn({
            system,
            history: this.history(conv),
            tools: decls,
            computer: computerOn,
            signal: ctrl.signal,
            onPartial: (parts) =>
              emit({ conversationId, message: { id: draftId, role: 'assistant', parts, createdAt: Date.now() } })
          })
        let out: Awaited<ReturnType<Provider['runTurn']>>
        try {
          out = await turn()
        } catch (e) {
          // The model said the request is too long: compact, then try this step once more.
          if (ctrl.signal.aborted || !isContextOverflow(e)) throw e
          const done = await this.compactInPlace(conv, provider, { trigger: 'overflow', window, fixed, signal: ctrl.signal, step })
          if (!done) throw e
          out = await turn()
        }
        await commit({
          id: draftId,
          role: 'assistant',
          parts: out.parts,
          createdAt: Date.now(),
          providerData: out.providerData,
          meta: out.meta
        })
        if (out.meta.stopReason === 'model_context_window_exceeded' && !ctrl.signal.aborted) {
          // The answer ran into the end of the window: make room so "继续" has space to finish.
          const done = await this.compactInPlace(conv, provider, { trigger: 'overflow', window, fixed, signal: ctrl.signal, step }).catch(() => null)
          if (done) await commit(notice('info', '上下文满了，我已把前文压缩成摘要。可以说“继续”。'))
          break
        }
        if (out.stopReason !== 'tool_use') break

        const calls = out.parts.filter((p): p is ToolCall => p.type === 'tool_call')
        if (!calls.length) break
        const results = await this.runTools(calls, byName, conv, ctrl.signal, step, confirm)
        await commit({ id: randomUUID(), role: 'user', parts: results, createdAt: Date.now() })
        if (step === settings.maxSteps) await commit(notice('warning', `已达到单次最多 ${settings.maxSteps} 步，先停在这里。可以说“继续”。`))
      }
    } catch (err) {
      if (!ctrl.signal.aborted) {
        emit({ conversationId, error: errorText(err) })
        await commit(notice('error', `出错了：${friendlyError(err)}`)).catch(() => {})
      }
    } finally {
      this.deps.computer.endTurn()
      if (ctrl.signal.aborted) {
        const text =
          interrupt === 'takeover'
            ? '你移动了鼠标，我已停下，控制权在你手上。'
            : interrupt === 'stopped'
              ? '你按了停止，我已停下。'
              : '已停止。'
        await commit(notice('info', text)).catch(() => {})
      }
      this.running.delete(conversationId)
      emit({ conversationId, state: { status: 'idle' }, done: true })
    }
    return produced
  }

  /** Tools, their declarations and the system prompt for a conversation. */
  private async prepare(conv: Conversation): Promise<{ tools: ToolSpec[]; decls: ToolDecl[]; system: string; computerOn: boolean }> {
    const computerOn = conv.computerUse && conv.mode !== 'chat'
    const tools = this.deps.tools(conv)
    const decls = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: toolInputSchema(t) }))
    const system = this.deps.system
      ? await this.deps.system(conv)
      : systemPrompt({ computerUse: computerOn, platform: this.deps.platform ?? process.platform })
    return { tools, decls, system, computerOn }
  }

  /** The messages sent to the model: the latest summary and what came after it, with old screenshots trimmed. */
  history(conv: Conversation): ChatMessage[] {
    return this.prune(contextView(conv.messages))
  }

  private prune = (view: ChatMessage[]): ChatMessage[] => pruneOldScreenshots(view, this.deps.keepScreenshots ?? KEEP_SCREENSHOTS)

  /** Inserts a compaction marker into the conversation and saves it. Returns null when there was nothing to compact. */
  private async compactInPlace(
    conv: Conversation,
    provider: Provider,
    args: { trigger: CompactionPart['trigger']; window: number; fixed: number; signal: AbortSignal; step: number; upto?: number; keepRatio?: number }
  ): Promise<ChatMessage | null> {
    const { emit } = this.deps
    emit({ conversationId: conv.id, state: { status: 'running', step: args.step, activity: '正在压缩上下文…' } })
    const built = await buildCompaction(conv.messages, provider, { ...args, transform: this.prune })
    if (!built || args.signal.aborted) return null
    conv.messages.splice(built.insertAt, 0, built.marker)
    conv.updatedAt = Date.now()
    await this.deps.store.saveConversation(conv)
    emit({ conversationId: conv.id, messages: [...conv.messages] })
    emit({ conversationId: conv.id, state: { status: 'running', step: args.step } })
    return built.marker
  }

  /**
   * The user asked to compact: through `uptoMessageId` ("压缩到这里"), or, without it, all but
   * the newest messages. Throws with a plain reason when there is nothing to compact.
   */
  async compact(conversationId: string, uptoMessageId?: string): Promise<Conversation> {
    if (this.running.has(conversationId)) throw new Error('这个对话正在运行，等它停下再压缩。')
    const conv = await this.deps.store.getConversation(conversationId)
    if (!conv) throw new Error('Conversation not found')
    const ctrl = new AbortController()
    this.running.set(conversationId, ctrl)
    const { emit } = this.deps
    try {
      const settings = this.deps.store.getSettings()
      const provider = this.deps.provider(settings, conv)
      const { decls, system, computerOn } = await this.prepare(conv)
      let upto: number | undefined
      if (uptoMessageId) {
        upto = conv.messages.findIndex((m) => m.id === uptoMessageId)
        if (upto < 0) throw new Error('找不到这条消息。')
      }
      const marker = await this.compactInPlace(conv, provider, {
        trigger: 'manual',
        window: contextWindowFor(settings, provider.model),
        fixed: fixedTokens(system, decls, computerOn),
        signal: ctrl.signal,
        step: 0,
        upto,
        keepRatio: MANUAL_KEEP_RATIO
      })
      if (!marker && !ctrl.signal.aborted) throw new Error('这里之前没有可以压缩的内容。')
      return conv
    } catch (e) {
      throw new Error(ctrl.signal.aborted ? '已停止压缩。' : `压缩没有成功：${friendlyError(e)}`)
    } finally {
      this.running.delete(conversationId)
      emit({ conversationId, state: { status: 'idle' }, done: true })
    }
  }

  /** How full the conversation's context is (for the usage pill). */
  async contextUsage(conversationId: string): Promise<ContextUsage | null> {
    const conv = await this.deps.store.getConversation(conversationId)
    if (!conv) return null
    const settings = this.deps.store.getSettings()
    const provider = this.deps.provider(settings, conv)
    const { decls, system, computerOn } = await this.prepare(conv)
    const m = measureContext(conv.messages, fixedTokens(system, decls, computerOn), this.prune)
    return { tokens: m.tokens, window: contextWindowFor(settings, provider.model), measured: m.measured }
  }

  /** A crash can leave tool calls without results; the APIs reject that, so answer them. */
  private async repairDangling(conv: Conversation, commit: (m: ChatMessage) => Promise<void>): Promise<void> {
    const last = [...conv.messages].reverse().find((m) => m.parts.some((p) => p.type !== 'notice'))
    if (!last || last.role !== 'assistant') return
    const calls = last.parts.filter((p): p is ToolCall => p.type === 'tool_call')
    if (!calls.length) return
    await commit({
      id: randomUUID(),
      role: 'user',
      createdAt: Date.now(),
      parts: calls.map((c) => ({
        type: 'tool_result',
        toolCallId: c.id,
        name: c.name,
        ...(c.toolset ? { toolset: c.toolset } : {}),
        content: [{ type: 'text', text: NOT_EXECUTED_INTERRUPTED }],
        isError: true
      }))
    })
  }

  /**
   * Run one turn's tool calls in order. Computer actions are a batch: after the first one fails,
   * the rest are not run and say so.
   */
  async runTools(
    calls: ToolCall[],
    byName: Map<string, ToolSpec>,
    conv: Conversation,
    signal: AbortSignal,
    step: number,
    confirm: (req: ConfirmRequest) => Promise<ConfirmAnswer> = async () => 'deny'
  ): Promise<Part[]> {
    const { computer, emit } = this.deps
    const results: Part[] = []
    let computerFailed = false
    /** The last computer action that ran, and where its result is. */
    let lastAct: { member: string; index: number } | null = null
    const ctx: ToolContext = {
      signal,
      conversationId: conv.id,
      ensureComputerSession: async (activity) => {
        if (!conv.computerUse || conv.mode === 'chat') throw new ToolDeclined('Computer use is off in this conversation. Ask the user to turn it on.')
        await computer.ensure(activity, conv.guide ? { readOnly: true } : conv.voice ? { voice: true } : undefined)
        emit({ conversationId: conv.id, state: { status: 'computer', step, activity } })
      },
      setActivity: (a) => computer.setActivity(a),
      confirm
    }

    for (const call of calls) {
      const result = (content: ToolResultContent[], isError = false): void => {
        results.push({
          type: 'tool_result',
          toolCallId: call.id,
          name: call.name,
          ...(call.toolset ? { toolset: call.toolset } : {}),
          content,
          ...(isError ? { isError: true } : {})
        })
      }
      const fail = (t: string): void => result([{ type: 'text', text: t }], true)

      if (signal.aborted) {
        fail(NOT_EXECUTED_INTERRUPTED)
        continue
      }
      const cc = asComputerCall(call)
      if (cc) {
        if (computerFailed) {
          fail(NOT_EXECUTED_AFTER_FAILURE)
          continue
        }
        try {
          if (!(COMPUTER_MEMBERS as string[]).includes(cc.member)) throw new Error(`Unknown computer action: ${cc.member}`)
          if (conv.guide && !GUIDE_MEMBERS.has(cc.member)) {
            fail(GUIDE_REFUSAL)
            continue
          }
          const label = describeMember(cc.member, cc.input)
          await ctx.ensureComputerSession(label)
          emit({ conversationId: conv.id, state: { status: 'computer', step, activity: label } })
          result(await computer.run(cc.member as ComputerMember, cc.input, signal))
          lastAct = { member: cc.member, index: results.length - 1 }
        } catch (e) {
          computerFailed = true
          fail(signal.aborted ? NOT_EXECUTED_INTERRUPTED : errorText(e))
        }
        continue
      }

      const tool = byName.get(call.name)
      if (!tool) {
        fail(`Unknown tool: ${call.name}`)
        continue
      }
      const parsed = tool.schema.safeParse(call.input ?? {})
      if (!parsed.success) {
        fail(`Invalid input for ${call.name}: ${parsed.error.message}. Send the call again with valid JSON input.`)
        continue
      }
      lastAct = null
      try {
        const label = tool.describe(parsed.data)
        emit({ conversationId: conv.id, state: { status: 'running', step, activity: label } })
        result(await tool.run(parsed.data, ctx))
      } catch (e) {
        fail(signal.aborted ? NOT_EXECUTED_INTERRUPTED : errorText(e))
      }
    }
    if (lastAct && !computerFailed && !signal.aborted && !LOOK_MEMBERS.has(lastAct.member) && this.deps.autoScreenshot !== false) {
      await this.attachScreenshot(results[lastAct.index], signal)
    }
    return results
  }

  /** Adds the screen as it is now to a computer action's result. Best effort: on failure the result stays as it was. */
  private async attachScreenshot(part: Part, signal: AbortSignal): Promise<void> {
    if (part.type !== 'tool_result') return
    try {
      const sleep = this.deps.sleep ?? defaultSleep
      await sleep(SETTLE_MS, signal)
      if (signal.aborted) return
      const shot = await this.deps.computer.run('screenshot', {}, signal)
      const images = shot.filter((c) => c.type === 'image')
      if (!images.length) return
      part.content = [
        ...part.content.filter((c) => !(c.type === 'text' && c.text === 'OK')),
        { type: 'text', text: 'Done. The screen now (no need to take another screenshot unless you need to wait for something):' },
        ...images
      ]
    } catch {
      /* keep the plain result */
    }
  }
}

const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
  })
