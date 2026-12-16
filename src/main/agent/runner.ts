import { randomUUID } from 'node:crypto'
import type { AgentEvent, ChatMessage, Conversation, Part, Settings, ToolResultContent } from '@shared/types'
import { COMPUTER_MEMBERS, describeMember, type ComputerMember } from '../computer/driver'
import type { ComputerPort, InterruptReason } from '../computer/runtime'
import { inputSchema, ToolDeclined, type ToolContext, type ToolSpec } from '../tools/types'
import { systemPrompt } from './systemPrompt'
import {
  asComputerCall,
  NOT_EXECUTED_AFTER_FAILURE,
  NOT_EXECUTED_INTERRUPTED,
  type Provider
} from './providers/types'

export interface ConversationStore {
  getConversation(id: string): Promise<Conversation | undefined>
  saveConversation(c: Conversation): Promise<void>
  getSettings(): Settings
}

export interface RunnerDeps {
  store: ConversationStore
  provider: (settings: Settings) => Provider
  tools: (opts: { computerUse: boolean }) => ToolSpec[]
  computer: ComputerPort
  emit: (e: AgentEvent) => void
  platform?: string
}

type ToolCall = Extract<Part, { type: 'tool_call' }>

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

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
  async send(conversationId: string, userParts: Part[]): Promise<void> {
    if (this.running.has(conversationId)) throw new Error('This conversation is already running.')
    const conv = await this.deps.store.getConversation(conversationId)
    if (!conv) throw new Error('Conversation not found')
    const ctrl = new AbortController()
    this.running.set(conversationId, ctrl)
    let interrupt: InterruptReason | 'user' | null = null
    const { emit } = this.deps
    const settings = this.deps.store.getSettings()

    const commit = async (m: ChatMessage): Promise<void> => {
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

      const provider = this.deps.provider(settings)
      const tools = this.deps.tools({ computerUse: conv.computerUse })
      const byName = new Map(tools.map((t) => [t.name, t]))
      const decls = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: inputSchema(t.schema) }))
      const system = systemPrompt({ computerUse: conv.computerUse, platform: this.deps.platform ?? process.platform })

      for (let step = 1; step <= settings.maxSteps; step++) {
        if (ctrl.signal.aborted) break
        emit({ conversationId, state: { status: 'running', step } })
        const draftId = randomUUID()
        const out = await provider.runTurn({
          system,
          history: conv.messages,
          tools: decls,
          computer: conv.computerUse,
          signal: ctrl.signal,
          onPartial: (parts) =>
            emit({ conversationId, message: { id: draftId, role: 'assistant', parts, createdAt: Date.now() } })
        })
        await commit({
          id: draftId,
          role: 'assistant',
          parts: out.parts,
          createdAt: Date.now(),
          providerData: out.providerData,
          meta: out.meta
        })
        if (out.stopReason !== 'tool_use') break

        const calls = out.parts.filter((p): p is ToolCall => p.type === 'tool_call')
        if (!calls.length) break
        const results = await this.runTools(calls, byName, conv, ctrl.signal, step)
        await commit({ id: randomUUID(), role: 'user', parts: results, createdAt: Date.now() })
        if (step === settings.maxSteps) await commit(notice('warning', `已达到单次最多 ${settings.maxSteps} 步，先停在这里。可以说“继续”。`))
      }
    } catch (err) {
      if (!ctrl.signal.aborted) {
        emit({ conversationId, error: errorText(err) })
        await commit(notice('error', `出错了：${errorText(err)}`)).catch(() => {})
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
    step: number
  ): Promise<Part[]> {
    const { computer, emit } = this.deps
    const results: Part[] = []
    let computerFailed = false
    const ctx: ToolContext = {
      signal,
      conversationId: conv.id,
      ensureComputerSession: async (activity) => {
        if (!conv.computerUse) throw new ToolDeclined('Computer use is off in this conversation. Ask the user to turn it on.')
        await computer.ensure(activity)
        emit({ conversationId: conv.id, state: { status: 'computer', step, activity } })
      },
      setActivity: (a) => computer.setActivity(a)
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
          const label = describeMember(cc.member, cc.input)
          await ctx.ensureComputerSession(label)
          emit({ conversationId: conv.id, state: { status: 'computer', step, activity: label } })
          result(await computer.run(cc.member as ComputerMember, cc.input, signal))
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
      try {
        const label = tool.describe(parsed.data)
        emit({ conversationId: conv.id, state: { status: 'running', step, activity: label } })
        result(await tool.run(parsed.data, ctx))
      } catch (e) {
        fail(signal.aborted ? NOT_EXECUTED_INTERRUPTED : errorText(e))
      }
    }
    return results
  }
}
