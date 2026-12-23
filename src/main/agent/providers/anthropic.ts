import Anthropic from '@anthropic-ai/sdk'
import type {
  BetaContentBlock,
  BetaContentBlockParam,
  BetaMessage,
  BetaMessageParam,
  BetaToolUnion
} from '@anthropic-ai/sdk/resources/beta/messages/messages'
import type { ChatMessage, Effort, Part, ToolResultContent } from '@shared/types'
import { inputSchema } from '../../tools/types'
import { COMPUTER_TOOL_SCHEMA } from '../../computer/driver'
import { supportsAdaptiveThinking, supportsComputerToolset, supportsFallbacks } from '../models'
import { asComputerCall, attachmentText, type Provider, type StopReason, type TurnInput, type TurnOutput } from './types'

const FALLBACK_BETA = 'server-side-fallback-2026-07-01'
const COMPUTER_SINGLE_DESCRIPTION =
  'Control the computer: take screenshots, move/click the mouse, type, press keys, scroll. ' +
  'Coordinates are pixels in the latest screenshot.'

export interface AnthropicOptions {
  apiKey: string | null
  baseURL: string
  model: string
  effort: Effort
}

export class AnthropicProvider implements Provider {
  readonly kind = 'anthropic' as const
  readonly model: string
  readonly computerForm: 'toolset' | 'single'
  private client: Anthropic

  constructor(private opts: AnthropicOptions) {
    this.model = opts.model
    this.computerForm = supportsComputerToolset(opts.model) ? 'toolset' : 'single'
    // With no key, the SDK resolves credentials itself (ANTHROPIC_API_KEY, or an `ant auth login` profile).
    const base = opts.baseURL ? { baseURL: opts.baseURL } : {}
    this.client = opts.apiKey ? new Anthropic({ apiKey: opts.apiKey, ...base }) : new Anthropic(base)
  }

  buildMessages(history: ChatMessage[]): BetaMessageParam[] {
    return toAnthropicMessages(history, this.computerForm)
  }

  buildTools(input: Pick<TurnInput, 'tools' | 'computer'>): BetaToolUnion[] {
    const tools: BetaToolUnion[] = input.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema as any,
      eager_input_streaming: true
    }))
    if (input.computer) {
      if (this.computerForm === 'toolset') tools.push({ type: 'computer_toolset_20260801' } as BetaToolUnion)
      else
        tools.push({
          name: 'computer',
          description: COMPUTER_SINGLE_DESCRIPTION,
          input_schema: inputSchema(COMPUTER_TOOL_SCHEMA) as any,
          eager_input_streaming: true
        })
    }
    return tools
  }

  async runTurn(input: TurnInput): Promise<TurnOutput> {
    const params: Record<string, unknown> = {
      model: this.model,
      max_tokens: 64000,
      system: input.system,
      messages: this.buildMessages(input.history),
      cache_control: { type: 'ephemeral' }
    }
    const tools = this.buildTools(input)
    if (tools.length) params.tools = tools
    if (supportsAdaptiveThinking(this.model)) {
      params.thinking = { type: 'adaptive', display: 'summarized' }
      params.output_config = { effort: this.opts.effort }
    }
    if (supportsFallbacks(this.model)) {
      params.betas = [FALLBACK_BETA]
      params.fallbacks = 'default'
    }

    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const stream = this.client.beta.messages.stream(params as any, { signal: input.signal })
        let timer: ReturnType<typeof setTimeout> | null = null
        stream.on('streamEvent', (_e, snapshot) => {
          if (timer) return
          timer = setTimeout(() => {
            timer = null
            input.onPartial(fromAnthropicContent(snapshot.content as BetaContentBlock[]))
          }, 80)
        })
        try {
          const msg = await stream.finalMessage()
          return finishTurn(msg as BetaMessage, this.model)
        } finally {
          // A partial still waiting would land after the message is committed and show it twice.
          if (timer) clearTimeout(timer)
        }
      } catch (err) {
        // The SDK's tolerant parser failed on streamed tool input: retry the request (at most twice).
        // Typed API errors (rate limits, 4xx/5xx) and aborts are rethrown.
        if (
          err instanceof Anthropic.AnthropicError &&
          !(err instanceof Anthropic.APIError) &&
          /Unable to parse tool parameter JSON/.test(err.message) &&
          attempt < 2
        ) {
          lastError = err
          continue
        }
        throw err
      }
    }
    throw lastError
  }
}

function finishTurn(msg: BetaMessage, requested: string): TurnOutput {
  const parts = fromAnthropicContent(msg.content)
  let stopReason: StopReason
  switch (msg.stop_reason) {
    case 'tool_use':
      stopReason = 'tool_use'
      break
    case 'end_turn':
    case 'stop_sequence':
      stopReason = 'end_turn'
      break
    case 'max_tokens':
    case 'model_context_window_exceeded':
      stopReason = 'max_tokens'
      parts.push({ type: 'notice', level: 'warning', text: '回答达到长度上限，已停止。可以说“继续”。' })
      break
    case 'refusal': {
      stopReason = 'refusal'
      const cat = msg.stop_details?.category
      parts.push({
        type: 'notice',
        level: 'warning',
        text: `模型拒绝了这个请求${cat ? `（类别：${cat}）` : ''}。可以换个说法，或在设置里换一个模型。`
      })
      break
    }
    default:
      stopReason = 'other'
  }
  return {
    parts,
    stopReason,
    providerData: { anthropic: { model: requested, content: msg.content as unknown[] } },
    meta: {
      model: msg.model,
      stopReason: msg.stop_reason ?? undefined,
      inputTokens: msg.usage?.input_tokens,
      outputTokens: msg.usage?.output_tokens,
      contextTokens: contextTokensOf(msg.usage)
    }
  }
}

/** input_tokens counts only the uncached part; the context also holds what was read from or written to the cache. */
export function contextTokensOf(
  usage: { input_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } | null | undefined
): number | undefined {
  if (!usage || typeof usage.input_tokens !== 'number') return undefined
  return usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
}

export function fromAnthropicContent(content: BetaContentBlock[]): Part[] {
  const parts: Part[] = []
  for (const b of content) {
    switch (b.type) {
      case 'text':
        if (b.text) parts.push({ type: 'text', text: b.text })
        break
      case 'thinking':
        if (b.thinking) parts.push({ type: 'thinking', text: b.thinking })
        break
      case 'tool_use':
        parts.push({
          type: 'tool_call',
          id: b.id,
          name: b.name,
          input: b.input ?? {},
          ...(b.toolset_name === 'computer' ? { toolset: 'computer' as const } : {})
        })
        break
      case 'fallback':
        parts.push({ type: 'notice', level: 'info', text: `已改由 ${b.to.model} 回答。` })
        break
      default:
        break
    }
  }
  return parts
}

function resultContent(content: ToolResultContent[]): Array<BetaContentBlockParam> {
  return content.map((c) =>
    c.type === 'text'
      ? { type: 'text' as const, text: c.text || '(empty)' }
      : { type: 'image' as const, source: { type: 'base64' as const, media_type: c.image.mediaType, data: c.image.data } }
  ) as BetaContentBlockParam[]
}

/** Stored history → Anthropic messages. Assistant turns from Claude are replayed byte-for-byte. */
export function toAnthropicMessages(history: ChatMessage[], form: 'toolset' | 'single'): BetaMessageParam[] {
  const out: BetaMessageParam[] = []
  const push = (role: 'user' | 'assistant', blocks: BetaContentBlockParam[]): void => {
    if (blocks.length === 0) return
    const last = out[out.length - 1]
    if (last && last.role === role) (last.content as BetaContentBlockParam[]).push(...blocks)
    else out.push({ role, content: blocks })
  }

  for (const m of history) {
    if (m.role === 'assistant') {
      const raw = m.providerData?.anthropic?.content
      if (raw && raw.length) {
        push('assistant', raw as BetaContentBlockParam[])
        continue
      }
      const blocks: BetaContentBlockParam[] = []
      for (const p of m.parts) {
        if (p.type === 'text' && p.text) blocks.push({ type: 'text', text: p.text })
        if (p.type === 'tool_call') blocks.push(toolUseBlock(p, form))
      }
      push('assistant', blocks)
      continue
    }
    const blocks: BetaContentBlockParam[] = []
    for (const p of m.parts) {
      switch (p.type) {
        case 'text':
          if (p.text) blocks.push({ type: 'text', text: p.text })
          break
        case 'image':
          blocks.push({ type: 'image', source: { type: 'base64', media_type: p.image.mediaType, data: p.image.data } })
          break
        case 'attachment': {
          blocks.push({ type: 'text', text: attachmentText(p.attachment) })
          const img = p.attachment.kind === 'element' ? p.attachment.image : p.attachment.kind === 'image' ? p.attachment.image : undefined
          if (img) blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } })
          const f = p.attachment
          if (f.kind === 'file' && f.data && f.mediaType === 'application/pdf')
            blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data }, title: f.name } as BetaContentBlockParam)
          else if (f.kind === 'file' && f.data && f.mediaType.startsWith('image/'))
            blocks.push({ type: 'image', source: { type: 'base64', media_type: f.mediaType as 'image/png', data: f.data } })
          break
        }
        case 'tool_result': {
          const computer = p.toolset === 'computer' || p.name === 'computer'
          blocks.push({
            type: 'tool_result',
            tool_use_id: p.toolCallId,
            content: resultContent(p.content) as any,
            ...(p.isError ? { is_error: true } : {}),
            ...(computer && form === 'toolset' ? { toolset_name: 'computer' } : {})
          })
          break
        }
        default:
          break
      }
    }
    push('user', blocks)
  }
  return out
}

function toolUseBlock(p: Extract<Part, { type: 'tool_call' }>, form: 'toolset' | 'single'): BetaContentBlockParam {
  const c = asComputerCall(p)
  if (c && form === 'toolset')
    return { type: 'tool_use', id: p.id, name: c.member, input: c.input, toolset_name: 'computer' }
  if (c) return { type: 'tool_use', id: p.id, name: 'computer', input: { action: c.member, ...c.input } }
  return { type: 'tool_use', id: p.id, name: p.name, input: p.input ?? {} }
}
