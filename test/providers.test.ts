import { describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '../src/shared/types'

vi.mock('electron', () => ({}))
const { toAnthropicMessages, fromAnthropicContent } = await import('../src/main/agent/providers/anthropic')
const { toOpenAIMessages } = await import('../src/main/agent/providers/openai')

const img = { mediaType: 'image/jpeg' as const, data: 'AAAA' }

const history: ChatMessage[] = [
  { id: '1', role: 'user', createdAt: 0, parts: [{ type: 'text', text: '打开备忘录' }] },
  {
    id: '2',
    role: 'assistant',
    createdAt: 0,
    parts: [{ type: 'tool_call', id: 'tu_1', name: 'screenshot', input: {}, toolset: 'computer' }],
    providerData: {
      anthropic: {
        model: 'claude-opus-5-5',
        content: [
          { type: 'thinking', thinking: 'plan', signature: 'sig' },
          { type: 'tool_use', id: 'tu_1', name: 'screenshot', input: {}, toolset_name: 'computer' }
        ]
      }
    }
  },
  {
    id: '3',
    role: 'user',
    createdAt: 0,
    parts: [{ type: 'tool_result', toolCallId: 'tu_1', name: 'screenshot', toolset: 'computer', content: [{ type: 'image', image: img }] }]
  },
  { id: '4', role: 'assistant', createdAt: 0, parts: [{ type: 'notice', level: 'info', text: '已停止。' }] },
  { id: '5', role: 'user', createdAt: 0, parts: [{ type: 'text', text: '继续' }] }
]

describe('Anthropic history conversion', () => {
  it('replays assistant content verbatim and tags computer results with toolset_name', () => {
    const msgs = toAnthropicMessages(history, 'toolset')
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(msgs[1].content).toEqual(history[1].providerData!.anthropic!.content)
    const last = msgs[2].content as unknown as Array<Record<string, unknown>>
    expect(last[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_1', toolset_name: 'computer' })
    // The notice-only assistant message drops out and the two user messages merge.
    expect(last[1]).toEqual({ type: 'text', text: '继续' })
  })

  it('converts single-tool computer calls from another provider into toolset members', () => {
    const h: ChatMessage[] = [
      { id: 'a', role: 'user', createdAt: 0, parts: [{ type: 'text', text: 'hi' }] },
      { id: 'b', role: 'assistant', createdAt: 0, parts: [{ type: 'tool_call', id: 'call_1', name: 'computer', input: { action: 'left_click', coordinate: [1, 2] } }] },
      { id: 'c', role: 'user', createdAt: 0, parts: [{ type: 'tool_result', toolCallId: 'call_1', name: 'computer', content: [{ type: 'text', text: 'OK' }] }] }
    ]
    const msgs = toAnthropicMessages(h, 'toolset')
    expect(msgs[1].content).toEqual([{ type: 'tool_use', id: 'call_1', name: 'left_click', input: { coordinate: [1, 2] }, toolset_name: 'computer' }])
    expect((msgs[2].content as unknown as Array<Record<string, unknown>>)[0].toolset_name).toBe('computer')
  })

  it('reads toolset tool_use blocks back as computer calls', () => {
    const parts = fromAnthropicContent([
      { type: 'text', text: 'ok', citations: null },
      { type: 'tool_use', id: 'x', name: 'left_click', input: { coordinate: [3, 4] }, toolset_name: 'computer' }
    ] as never)
    expect(parts[1]).toEqual({ type: 'tool_call', id: 'x', name: 'left_click', input: { coordinate: [3, 4] }, toolset: 'computer' })
  })
})

describe('OpenAI history conversion', () => {
  it('sends tool results as tool messages with images in a following user message', () => {
    const msgs = toOpenAIMessages(history)
    const roles = msgs.map((m) => m.role)
    expect(roles).toEqual(['user', 'assistant', 'tool', 'user', 'user'])
    const assistant = msgs[1] as { tool_calls: Array<{ function: { name: string; arguments: string } }> }
    expect(assistant.tool_calls[0].function.name).toBe('computer')
    expect(JSON.parse(assistant.tool_calls[0].function.arguments)).toEqual({ action: 'screenshot' })
    const imgMsg = msgs[3] as { content: Array<{ type: string }> }
    expect(imgMsg.content.some((c) => c.type === 'image_url')).toBe(true)
  })

  it('leaves out reasoning_content unless asked (plain OpenAI rejects unknown fields on some servers)', () => {
    const msgs = toOpenAIMessages(history)
    expect('reasoning_content' in msgs[1]).toBe(false)
  })
})

describe('DeepSeek history conversion', () => {
  const thinkingHistory: ChatMessage[] = [
    { id: '1', role: 'user', createdAt: 0, parts: [{ type: 'text', text: '查天气' }] },
    {
      id: '2',
      role: 'assistant',
      createdAt: 0,
      parts: [
        { type: 'thinking', text: '先打开网页' },
        { type: 'tool_call', id: 'c1', name: 'browser_open', input: { url: 'https://example.com' } }
      ]
    },
    { id: '3', role: 'user', createdAt: 0, parts: [{ type: 'tool_result', toolCallId: 'c1', name: 'browser_open', content: [{ type: 'text', text: 'ok' }] }] },
    { id: '4', role: 'assistant', createdAt: 0, parts: [{ type: 'text', text: '晴' }] }
  ]

  it('sends reasoning_content back on every assistant turn, empty when there was none', () => {
    const msgs = toOpenAIMessages(thinkingHistory, { reasoningContent: true }) as Array<{ role: string; reasoning_content?: string }>
    const assistants = msgs.filter((m) => m.role === 'assistant')
    expect(assistants.map((m) => m.reasoning_content)).toEqual(['先打开网页', ''])
  })

  it('replaces images with a text note for text-only models', () => {
    const msgs = toOpenAIMessages(history, { images: false })
    const json = JSON.stringify(msgs)
    expect(json).not.toContain('image_url')
    expect(json).toContain('image omitted')
  })
})

describe('portable tool schemas for strict OpenAI-compatible servers', () => {
  it('rewrites tuple items as one items schema with a fixed length, everywhere in the tree', async () => {
    const { portableSchema } = await import('../src/main/agent/providers/openai')
    const { inputSchema } = await import('../src/main/tools/types')
    const { COMPUTER_TOOL_SCHEMA } = await import('../src/main/computer/driver')
    const out = portableSchema(inputSchema(COMPUTER_TOOL_SCHEMA)) as { properties: Record<string, Record<string, unknown>> }
    const coord = out.properties.coordinate
    expect(Array.isArray(coord.items)).toBe(false)
    expect(coord.items).toEqual({ type: 'number' })
    expect(coord.minItems).toBe(2)
    expect(coord.maxItems).toBe(2)
    expect(coord.additionalItems).toBeUndefined()
    expect(JSON.stringify(out)).not.toMatch(/"items":\[/)
  })

  it('merges mixed tuple member types with anyOf', async () => {
    const { portableSchema } = await import('../src/main/agent/providers/openai')
    const out = portableSchema({ type: 'object', properties: { p: { type: 'array', items: [{ type: 'number' }, { type: 'string' }] } } }) as {
      properties: { p: { items: unknown } }
    }
    expect(out.properties.p.items).toEqual({ anyOf: [{ type: 'number' }, { type: 'string' }] })
  })
})
