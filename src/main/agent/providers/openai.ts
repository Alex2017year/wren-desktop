import OpenAI from 'openai'
import type {
  ChatCompletionContentPart,
  ChatCompletionMessageParam,
  ChatCompletionTool
} from 'openai/resources/chat/completions'
import type { ChatMessage, ImageData, Part } from '@shared/types'
import { inputSchema } from '../../tools/types'
import { COMPUTER_TOOL_SCHEMA } from '../../computer/driver'
import { asComputerCall, attachmentText, type Provider, type StopReason, type TurnInput, type TurnOutput } from './types'

export interface OpenAIOptions {
  apiKey: string | null
  baseURL: string
  model: string
  /** Which settings entry this adapter serves; DeepSeek reuses the Chat Completions wire format. */
  kind?: 'openai' | 'deepseek'
  /** Extra request-body fields, e.g. DeepSeek's `reasoning_effort`. */
  extraBody?: Record<string, unknown>
  history?: HistoryOptions
}

export interface HistoryOptions {
  /**
   * Send each assistant turn's reasoning back as `reasoning_content`. DeepSeek's thinking mode
   * requires this on every request that carries `tools`, or it answers 400.
   */
  reasoningContent?: boolean
  /** Whether the model accepts image parts. When false, images become a short text note. */
  images?: boolean
}

const IMAGE_OMITTED = '[image omitted: this model does not accept images]'

/**
 * JSON Schema that strict OpenAI-compatible servers accept. Draft-7 tuples (`items: [A, B]`, what
 * zod emits for z.tuple) are refused by DeepSeek ("is not of types boolean, object"), so a tuple
 * becomes one `items` schema plus a fixed length. Applied to every tool, MCP tools included.
 */
export function portableSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(portableSchema)
  if (!schema || typeof schema !== 'object') return schema
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) out[k] = portableSchema(v)
  const items = out.items
  if (Array.isArray(items)) {
    const uniq = items.filter((it, i) => items.findIndex((o) => JSON.stringify(o) === JSON.stringify(it)) === i)
    out.items = uniq.length === 1 ? uniq[0] : { anyOf: uniq }
    if (out.minItems === undefined) out.minItems = items.length
    if (out.maxItems === undefined) out.maxItems = items.length
    delete out.additionalItems
  }
  return out
}

const dataUrl = (img: ImageData): string => `data:${img.mediaType};base64,${img.data}`

/** Any OpenAI-compatible Chat Completions endpoint (OpenAI, a local server, a gateway). */
export class OpenAIProvider implements Provider {
  readonly kind: 'openai' | 'deepseek'
  readonly computerForm = 'single' as const
  readonly model: string
  private client: OpenAI
  private extraBody: Record<string, unknown>
  private historyOpts: HistoryOptions

  constructor(opts: OpenAIOptions) {
    this.kind = opts.kind ?? 'openai'
    this.model = opts.model
    this.extraBody = opts.extraBody ?? {}
    this.historyOpts = opts.history ?? {}
    this.client = new OpenAI({ apiKey: opts.apiKey ?? 'not-set', baseURL: opts.baseURL || undefined })
  }

  async runTurn(input: TurnInput): Promise<TurnOutput> {
    const tools: ChatCompletionTool[] = input.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: portableSchema(t.inputSchema) as Record<string, unknown> }
    }))
    if (input.computer)
      tools.push({
        type: 'function',
        function: {
          name: 'computer',
          description: 'Control the computer: screenshot, zoom, mouse, keyboard, scroll, wait. Coordinates are pixels in the latest screenshot.',
          parameters: portableSchema(inputSchema(COMPUTER_TOOL_SCHEMA)) as Record<string, unknown>
        }
      })

    const stream = await this.client.chat.completions.create(
      {
        model: this.model,
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: 'system', content: input.system }, ...toOpenAIMessages(input.history, this.historyOpts)],
        ...(tools.length ? { tools } : {}),
        ...this.extraBody
      },
      { signal: input.signal }
    )

    let text = ''
    let reasoning = ''
    let finish: string | null = null
    let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined
    const calls = new Map<number, { id: string; name: string; args: string }>()
    let last = 0
    const snapshot = (final: boolean): Part[] => {
      const parts: Part[] = []
      if (reasoning) parts.push({ type: 'thinking', text: reasoning })
      if (text) parts.push({ type: 'text', text })
      for (const c of [...calls.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1])) {
        let parsed: unknown = {}
        try {
          parsed = c.args ? JSON.parse(c.args) : {}
        } catch (e) {
          if (final) parsed = { __invalid_json: c.args }
        }
        parts.push({ type: 'tool_call', id: c.id, name: c.name, input: parsed })
      }
      return parts
    }

    for await (const chunk of stream) {
      if (chunk.usage) usage = chunk.usage
      const choice = chunk.choices?.[0]
      if (!choice) continue
      const d = choice.delta as typeof choice.delta & { reasoning_content?: string; reasoning?: string }
      if (d?.content) text += d.content
      const r = d?.reasoning_content ?? d?.reasoning
      if (r) reasoning += r
      for (const tc of d?.tool_calls ?? []) {
        const cur = calls.get(tc.index) ?? { id: '', name: '', args: '' }
        if (tc.id) cur.id = tc.id
        if (tc.function?.name) cur.name += tc.function.name
        if (tc.function?.arguments) cur.args += tc.function.arguments
        calls.set(tc.index, cur)
      }
      if (choice.finish_reason) finish = choice.finish_reason
      if (Date.now() - last > 80) {
        last = Date.now()
        input.onPartial(snapshot(false))
      }
    }

    const parts = snapshot(true)
    let stopReason: StopReason = 'other'
    if (finish === 'tool_calls' || (calls.size && finish === 'stop')) stopReason = 'tool_use'
    else if (finish === 'stop') stopReason = 'end_turn'
    else if (finish === 'length') {
      stopReason = 'max_tokens'
      parts.push({ type: 'notice', level: 'warning', text: '回答达到长度上限，已停止。可以说“继续”。' })
    } else if (finish === 'content_filter') {
      stopReason = 'refusal'
      parts.push({ type: 'notice', level: 'warning', text: '服务端的内容过滤拦下了这次回答。' })
    }
    // Some servers omit ids; tool results need them.
    parts.forEach((p, i) => {
      if (p.type === 'tool_call' && !p.id) p.id = `call_${Date.now().toString(36)}_${i}`
    })
    return {
      parts,
      stopReason,
      meta: { model: this.model, stopReason: finish ?? undefined, inputTokens: usage?.prompt_tokens, outputTokens: usage?.completion_tokens, contextTokens: usage?.prompt_tokens }
    }
  }
}

/**
 * Stored history → Chat Completions messages. Tool results can only carry text, so images from
 * a batch of results go in one user message right after them.
 */
export function toOpenAIMessages(history: ChatMessage[], opts: HistoryOptions = {}): ChatCompletionMessageParam[] {
  const images = opts.images ?? true
  const image = (img: ImageData): ChatCompletionContentPart =>
    images ? { type: 'image_url', image_url: { url: dataUrl(img) } } : { type: 'text', text: IMAGE_OMITTED }
  const out: ChatCompletionMessageParam[] = []
  for (const m of history) {
    if (m.role === 'assistant') {
      const text = m.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n')
      const calls = m.parts.filter((p): p is Extract<Part, { type: 'tool_call' }> => p.type === 'tool_call')
      if (!text && !calls.length) continue
      const reasoning = m.parts.filter((p) => p.type === 'thinking').map((p) => (p as { text: string }).text).join('\n')
      out.push({
        role: 'assistant',
        content: text || null,
        // Not in the OpenAI types; DeepSeek reads it. Empty for turns made by a non-thinking model.
        ...(opts.reasoningContent ? ({ reasoning_content: reasoning } as object) : {}),
        ...(calls.length
          ? {
              tool_calls: calls.map((c) => {
                const cc = asComputerCall(c)
                const name = cc ? 'computer' : c.name
                const args = cc ? { action: cc.member, ...cc.input } : c.input
                return { id: c.id, type: 'function' as const, function: { name, arguments: JSON.stringify(args ?? {}) } }
              })
            }
          : {})
      })
      continue
    }
    const content: ChatCompletionContentPart[] = []
    const resultImages: ChatCompletionContentPart[] = []
    for (const p of m.parts) {
      switch (p.type) {
        case 'tool_result': {
          const texts = p.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text)
          const imgs = p.content.filter((c) => c.type === 'image') as Array<{ type: 'image'; image: ImageData }>
          imgs.forEach((c, i) => {
            resultImages.push({ type: 'text', text: `Image ${i + 1} from tool call ${p.toolCallId}:` })
            resultImages.push(image(c.image))
          })
          const body = [p.isError ? 'ERROR: ' : '', texts.join('\n'), imgs.length ? `\n[${imgs.length} image(s) follow in the next message]` : '']
            .join('')
            .trim()
          out.push({ role: 'tool', tool_call_id: p.toolCallId, content: body || 'OK' })
          break
        }
        case 'text':
          if (p.text) content.push({ type: 'text', text: p.text })
          break
        case 'image':
          content.push(image(p.image))
          break
        case 'attachment': {
          content.push({ type: 'text', text: attachmentText(p.attachment) })
          const a = p.attachment
          const img = a.kind === 'element' || a.kind === 'image' ? a.image : undefined
          if (img) content.push(image(img))
          if (a.kind === 'file' && a.data && a.mediaType === 'application/pdf')
            content.push({ type: 'file', file: { filename: a.name, file_data: `data:application/pdf;base64,${a.data}` } } as never)
          else if (a.kind === 'file' && a.data && a.mediaType.startsWith('image/'))
            content.push(image({ mediaType: a.mediaType, data: a.data } as ImageData))
          break
        }
        default:
          break
      }
    }
    if (resultImages.length) out.push({ role: 'user', content: resultImages })
    if (content.length) out.push({ role: 'user', content })
  }
  return out
}
