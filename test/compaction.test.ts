import { describe, expect, it, vi } from 'vitest'
import type { ChatMessage, Conversation, Part, Settings } from '../src/shared/types'

vi.mock('electron', () => ({}))
const C = await import('../src/main/agent/compaction')
const { AgentRunner } = await import('../src/main/agent/runner')
const { toAnthropicMessages } = await import('../src/main/agent/providers/anthropic')
const { toOpenAIMessages } = await import('../src/main/agent/providers/openai')
type Provider = import('../src/main/agent/providers/types').Provider
type TurnInput = import('../src/main/agent/providers/types').TurnInput
type TurnOutput = import('../src/main/agent/providers/types').TurnOutput

let n = 0
const msg = (role: 'user' | 'assistant', parts: Part[], meta?: ChatMessage['meta']): ChatMessage => ({
  id: `m${++n}`,
  role,
  parts,
  createdAt: n,
  ...(meta ? { meta } : {})
})
const text = (role: 'user' | 'assistant', t: string, meta?: ChatMessage['meta']): ChatMessage => msg(role, [{ type: 'text', text: t }], meta)
const callMsg = (id: string, name = 'echo'): ChatMessage => msg('assistant', [{ type: 'tool_call', id, name, input: { text: 'x' } }])
const resultMsg = (id: string, out = 'ok', images = 0): ChatMessage =>
  msg('user', [
    {
      type: 'tool_result',
      toolCallId: id,
      name: 'echo',
      content: [{ type: 'text', text: out }, ...Array.from({ length: images }, () => ({ type: 'image' as const, image: { mediaType: 'image/png' as const, data: 'AAAA' } }))]
    }
  ])
const turn = (parts: Part[], stop: TurnOutput['stopReason'] = 'end_turn', meta: TurnOutput['meta'] = {}): TurnOutput => ({ parts, stopReason: stop, meta })
const isSummaryCall = (i: TurnInput): boolean => i.system === C.SUMMARY_SYSTEM
const promptOf = (i: TurnInput): string => (i.history[0].parts[0] as { text: string }).text

/** A long conversation: `pairs` user/assistant exchanges of `size` characters each. */
function longChat(pairs: number, size: number): ChatMessage[] {
  const out: ChatMessage[] = []
  for (let k = 0; k < pairs; k++) {
    out.push(text('user', `问题 ${k}: ${'q'.repeat(size)}`))
    out.push(text('assistant', `回答 ${k}: ${'a'.repeat(size)}`))
  }
  return out
}

describe('token estimates', () => {
  it('counts CJK characters as one token each and other text as four characters per token', () => {
    expect(C.estimateTextTokens('你好世界')).toBe(4)
    expect(C.estimateTextTokens('abcdefgh')).toBe(2)
    expect(C.estimateTextTokens('')).toBe(0)
    expect(C.messageTokens(resultMsg('t', 'abcd', 2))).toBeGreaterThan(2 * C.IMAGE_TOKENS)
  })

  it('picks a context window from the model, or the one the user set', () => {
    expect(C.defaultContextWindow('claude-opus-5-5')).toBe(200_000)
    expect(C.defaultContextWindow('claude-opus-5-5[1m]')).toBe(1_000_000)
    expect(C.defaultContextWindow('deepseek-flash')).toBe(128_000)
    expect(C.defaultContextWindow('some-local-model')).toBe(128_000)
    expect(C.contextWindowFor({ compaction: { auto: true, threshold: 80, contextWindow: 32000 } } as Settings, 'claude-opus-5-5')).toBe(32000)
    expect(C.compactionSettings({} as Settings)).toEqual(C.DEFAULT_COMPACTION)
    expect(C.compactionSettings({ compaction: { auto: true, threshold: 300, contextWindow: -5 } } as Settings)).toEqual({ auto: true, threshold: 95, contextWindow: 0 })
  })

  it('trusts the provider count only for messages made after the latest compaction', () => {
    const before = [text('user', 'hi'), text('assistant', 'hello', { contextTokens: 150_000, outputTokens: 10 })]
    expect(C.measureContext(before, 0)).toEqual({ tokens: 150_010, measured: true })
    // The kept assistant message still carries its old, large count; it must not count after compaction.
    const marker = msg('assistant', [{ type: 'compaction', summary: 's', trigger: 'auto', covered: 1, kept: 2 } as Part])
    const after = [text('user', 'old'), marker, ...before]
    const m = C.measureContext(after, 100)
    expect(m.measured).toBe(false)
    expect(m.tokens).toBeLessThan(1000)
    // A reply made after the compaction carries a fresh count, which is used.
    after.push(text('user', 'next'), text('assistant', 'fresh', { contextTokens: 2000, outputTokens: 5 }))
    expect(C.measureContext(after, 100)).toEqual({ tokens: 2005, measured: true })
  })
})

describe('estimates follow what is really sent', () => {
  it('does not count screenshots the request drops', async () => {
    const { pruneOldScreenshots } = await import('../src/main/agent/history')
    const msgs: ChatMessage[] = [text('user', 'go')]
    for (let k = 0; k < 20; k++) msgs.push(callMsg(`s${k}`), resultMsg(`s${k}`, 'ok', 1))
    const all = C.measureContext(msgs, 0).tokens
    const sent = C.measureContext(msgs, 0, (v) => pruneOldScreenshots(v, 3)).tokens
    expect(all).toBeGreaterThan(20 * C.IMAGE_TOKENS)
    expect(sent).toBeLessThan(6 * C.IMAGE_TOKENS)
  })
})

describe('the view the model sees', () => {
  it('is unchanged without a compaction', () => {
    const msgs = longChat(2, 10)
    expect(C.contextView(msgs)).toBe(msgs)
  })

  it('starts with the latest summary and keeps only the messages after its marker', () => {
    const msgs = longChat(3, 10)
    const first = msg('assistant', [{ type: 'compaction', summary: 'first', trigger: 'auto', covered: 2 }])
    const second = msg('assistant', [{ type: 'compaction', summary: 'second', trigger: 'manual', covered: 2 }])
    const all = [msgs[0], msgs[1], first, msgs[2], msgs[3], second, msgs[4], msgs[5]]
    const view = C.contextView(all)
    expect(view).toHaveLength(3)
    expect(view[0].role).toBe('user')
    expect((view[0].parts[0] as { text: string }).text).toContain('<conversation_summary>\nsecond\n</conversation_summary>')
    expect(view.slice(1)).toEqual([msgs[4], msgs[5]])
  })

  it('stays valid for both APIs when the kept part starts in the middle of a tool loop', () => {
    const all = [
      text('user', '开始'),
      callMsg('t1'),
      resultMsg('t1'),
      msg('assistant', [{ type: 'compaction', summary: 'S', trigger: 'overflow', covered: 3 }]),
      callMsg('t2'),
      resultMsg('t2'),
      text('assistant', '好了')
    ]
    const a = toAnthropicMessages(C.contextView(all), 'toolset')
    expect(a[0].role).toBe('user')
    expect(a.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    // Every tool_result answers a tool_use in the message right before it.
    for (let i = 0; i < a.length; i++) {
      const blocks = a[i].content as Array<{ type: string; tool_use_id?: string; id?: string }>
      for (const b of blocks.filter((x) => x.type === 'tool_result')) {
        const prev = a[i - 1].content as Array<{ type: string; id?: string }>
        expect(prev.some((x) => x.type === 'tool_use' && x.id === b.tool_use_id)).toBe(true)
      }
    }
    const o = toOpenAIMessages(C.contextView(all))
    expect(o.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant'])
  })
})

describe('where to cut', () => {
  it('never cuts between a tool call and its results, and prefers a cut before a user message', () => {
    const msgs = [
      text('user', 'a'.repeat(400)),
      text('assistant', 'b'.repeat(400)),
      text('user', 'c'.repeat(400)),
      callMsg('t1'),
      resultMsg('t1', 'r'.repeat(400)),
      text('assistant', 'd'.repeat(400))
    ]
    for (const keep of [10, 150, 300, 1000]) {
      const cut = C.chooseAutoCut(msgs, 0, keep)
      if (cut !== null) expect(msgs[cut].parts.some((p) => p.type === 'tool_call')).toBe(false)
    }
    // Room for the last user turn: cut right before it.
    expect(C.chooseAutoCut(msgs, 0, 400)).toBe(1)
    // Room for very little: cut after the tool results, inside the turn.
    expect(C.chooseAutoCut(msgs, 0, 10)).toBe(4)
  })

  it('returns null when there is nothing before the kept part', () => {
    expect(C.chooseAutoCut([text('user', 'hi')], 0, 1000)).toBeNull()
    expect(C.chooseAutoCut([], 0, 1000)).toBeNull()
  })

  it('moves a manual cut on a tool call forward to include its results', () => {
    const msgs = [text('user', 'go'), callMsg('t1'), resultMsg('t1'), text('assistant', 'done')]
    expect(C.snapManualCut(msgs, 1, 0)).toBe(2)
    expect(C.snapManualCut(msgs, 0, 0)).toBe(0)
    expect(C.snapManualCut(msgs, 3, 0)).toBe(3)
    // Before the latest compaction: refused.
    expect(C.snapManualCut(msgs, 0, 2)).toBeNull()
    // A dangling call at the end has no results to include.
    expect(C.snapManualCut([text('user', 'go'), callMsg('t9')], 1, 0)).toBeNull()
  })
})

describe('the transcript and the summary', () => {
  it('clips long tool output, mentions screenshots and leaves out thinking and notices', () => {
    const m = resultMsg('t1', 'x'.repeat(5000), 2)
    const t = C.transcriptOf(m)
    expect(t).toContain('[Tool result]')
    expect(t).toContain('(2 screenshots)')
    expect(t.length).toBeLessThan(1700)
    expect(t).not.toContain('AAAA')
    const a = msg('assistant', [{ type: 'thinking', text: 'secret plan' }, { type: 'notice', level: 'info', text: 'n' }, { type: 'text', text: '答案' }])
    expect(C.transcriptOf(a)).toBe('[Wren] 答案')
  })

  it('splits a long transcript into pieces under the budget and summarizes them one after another', async () => {
    const msgs = longChat(10, 2000) // ~20 blocks of ~500 tokens
    const chunks = C.transcriptChunks(msgs, 2000)
    expect(chunks.length).toBeGreaterThan(3)
    for (const c of chunks) expect(C.estimateTextTokens(c)).toBeLessThanOrEqual(2100)
    // One message bigger than the budget is cut into pieces too.
    expect(C.transcriptChunks([text('user', '字'.repeat(15000))], 2000).length).toBeGreaterThanOrEqual(7)

    const prompts: string[] = []
    const provider: Provider = {
      kind: 'anthropic',
      model: 'm',
      computerForm: 'toolset',
      runTurn: async (i) => {
        expect(i.tools).toEqual([])
        expect(i.computer).toBe(false)
        prompts.push(promptOf(i))
        return turn([{ type: 'text', text: `summary ${prompts.length}` }])
      }
    }
    const s = await C.summarize(provider, { previous: 'older', messages: msgs, chunkTokens: 2000, signal: new AbortController().signal })
    expect(s).toBe(`summary ${chunks.length}`)
    expect(prompts).toHaveLength(chunks.length)
    expect(prompts[0]).toContain('<previous_summary>\nolder\n</previous_summary>')
    expect(prompts[1]).toContain('<previous_summary>\nsummary 1\n</previous_summary>')
  })

  it('recognizes "too long" errors from Anthropic, OpenAI-style servers and DeepSeek', () => {
    const err = (message: string, status = 400): Error => Object.assign(new Error(message), { status })
    expect(C.isContextOverflow(err('prompt is too long: 210000 tokens > 200000 maximum'))).toBe(true)
    expect(C.isContextOverflow(err("This model's maximum context length is 128000 tokens."))).toBe(true)
    expect(C.isContextOverflow(err('context_length_exceeded'))).toBe(true)
    expect(C.isContextOverflow(err('Request too large', 413))).toBe(true)
    expect(C.isContextOverflow(err('rate limited', 429))).toBe(false)
    expect(C.isContextOverflow(err('invalid x-api-key', 401))).toBe(false)
  })
})

/** A runner whose provider answers summary requests and records the main turns. */
function setup(
  messages: ChatMessage[],
  settings: Partial<Settings>,
  main: (i: TurnInput, k: number) => TurnOutput | Promise<TurnOutput>,
  opts: { system?: string } = {}
) {
  const conv: Conversation = { id: 'c1', title: 't', createdAt: 0, updatedAt: 0, messages: [...messages], computerUse: false, mode: 'work' }
  const summaryPrompts: string[] = []
  const mainInputs: TurnInput[] = []
  const events: unknown[] = []
  const provider: Provider = {
    kind: 'anthropic',
    model: 'claude-opus-5-5',
    computerForm: 'toolset',
    runTurn: async (i) => {
      if (isSummaryCall(i)) {
        summaryPrompts.push(promptOf(i))
        return turn([{ type: 'text', text: `## 目标\n摘要 ${summaryPrompts.length}` }])
      }
      mainInputs.push(i)
      return main(i, mainInputs.length)
    }
  }
  const runner = new AgentRunner({
    store: { getConversation: async () => conv, saveConversation: async () => {}, getSettings: () => ({ maxSteps: 10, ...settings }) as Settings },
    provider: () => provider,
    tools: () => [],
    computer: { beginTurn: () => {}, ensure: async () => {}, run: async () => [], setActivity: () => {}, endTurn: () => {} } as never,
    emit: (e) => events.push(e),
    platform: 'linux',
    ...(opts.system ? { system: () => opts.system! } : {})
  })
  return { runner, conv, summaryPrompts, mainInputs, events }
}

const small = (threshold = 50, auto = true): Partial<Settings> => ({ compaction: { auto, threshold, contextWindow: 10_000 } })

describe('AgentRunner with compaction', () => {
  it('compacts on its own near the limit, sends the summary instead of the old messages, and keeps the originals', async () => {
    const history = longChat(12, 1600) // ~10k tokens, over 50% of a 10k window
    const system = 'You are Wren.\n<memory>\n用户喜欢简短回答\n</memory>'
    const { runner, conv, summaryPrompts, mainInputs, events } = setup(history, small(), () => turn([{ type: 'text', text: '好的' }]), { system })
    await runner.send('c1', [{ type: 'text', text: '继续' }])

    expect(summaryPrompts.length).toBeGreaterThan(0)
    const markers = conv.messages.filter((m) => m.parts[0]?.type === 'compaction')
    expect(markers).toHaveLength(1)
    const part = markers[0].parts[0] as Extract<Part, { type: 'compaction' }>
    expect(part.trigger).toBe('auto')
    expect(part.tokensAfter!).toBeLessThan(part.tokensBefore!)
    // Every original message is still stored, in order.
    expect(conv.messages.filter((m) => m.parts[0]?.type !== 'compaction').slice(0, history.length)).toEqual(history)

    const sent = mainInputs[0].history
    expect((sent[0].parts[0] as { text: string }).text).toContain('摘要')
    expect(sent.length).toBeLessThan(history.length)
    expect((sent.at(-1)!.parts[0] as { text: string }).text).toBe('继续')
    // The system prompt, with memory, is sent whole and never goes into the summary.
    expect(mainInputs[0].system).toBe(system)
    expect(summaryPrompts.join('')).not.toContain('用户喜欢简短回答')
    // The renderer is told to replace its list.
    expect(events.some((e) => (e as { messages?: unknown }).messages)).toBe(true)
  })

  it('does nothing below the threshold or with auto compaction off', async () => {
    const a = setup(longChat(2, 100), small(), () => turn([{ type: 'text', text: 'ok' }]))
    await a.runner.send('c1', [{ type: 'text', text: 'hi' }])
    expect(a.summaryPrompts).toHaveLength(0)
    const b = setup(longChat(12, 1600), small(50, false), () => turn([{ type: 'text', text: 'ok' }]))
    await b.runner.send('c1', [{ type: 'text', text: 'hi' }])
    expect(b.summaryPrompts).toHaveLength(0)
  })

  it('folds the previous summary into the next compaction', async () => {
    const { runner, conv, summaryPrompts } = setup(longChat(12, 1600), small(), () => turn([{ type: 'text', text: 'ok' }]))
    await runner.send('c1', [{ type: 'text', text: '一' }])
    for (let k = 0; k < 12; k++) conv.messages.push(text('user', 'q'.repeat(1600)), text('assistant', 'a'.repeat(1600)))
    const before = summaryPrompts.length
    await runner.send('c1', [{ type: 'text', text: '二' }])
    expect(summaryPrompts.length).toBeGreaterThan(before)
    expect(summaryPrompts[before]).toContain('<previous_summary>')
    expect(conv.messages.filter((m) => m.parts[0]?.type === 'compaction')).toHaveLength(2)
  })

  it('compacts and retries once when the model says the request is too long', async () => {
    const tooLong = Object.assign(new Error('prompt is too long: 210000 tokens > 200000 maximum'), { status: 400 })
    const { runner, conv, mainInputs, summaryPrompts } = setup(longChat(6, 400), small(80, false), (i, k) => {
      if (k === 1) throw tooLong
      return turn([{ type: 'text', text: '这次可以了' }])
    })
    await runner.send('c1', [{ type: 'text', text: '再来' }])
    expect(summaryPrompts.length).toBeGreaterThan(0)
    expect(mainInputs).toHaveLength(2)
    expect((mainInputs[1].history[0].parts[0] as { text: string }).text).toContain('<conversation_summary>')
    const marker = conv.messages.find((m) => m.parts[0]?.type === 'compaction')!
    expect((marker.parts[0] as { trigger: string }).trigger).toBe('overflow')
    expect((conv.messages.at(-1)!.parts[0] as { text: string }).text).toBe('这次可以了')
  })

  it('reports the error when compacting cannot help', async () => {
    const tooLong = Object.assign(new Error('prompt is too long'), { status: 400 })
    const { runner, conv } = setup([], small(80, false), () => {
      throw tooLong
    })
    await runner.send('c1', [{ type: 'text', text: 'hi' }])
    const last = conv.messages.at(-1)!.parts[0]
    expect(last.type).toBe('notice')
    expect((last as { text: string }).text).toContain('prompt is too long')
  })

  it('compacts mid tool loop without separating calls from their results', async () => {
    // A long single task: many tool rounds, each with a big result.
    let k = 0
    const { runner, conv, mainInputs } = setup([], { maxSteps: 30, ...small(60) }, () => {
      k++
      if (k > 14) return turn([{ type: 'text', text: '完成' }])
      return turn([{ type: 'tool_call', id: `t${k}`, name: 'missing_tool', input: { q: 'x'.repeat(2000) } }], 'tool_use')
    })
    await runner.send('c1', [{ type: 'text', text: '做一个长任务' }])
    expect(conv.messages.some((m) => m.parts[0]?.type === 'compaction')).toBe(true)
    for (const input of mainInputs) {
      const a = toAnthropicMessages(input.history, 'toolset')
      expect(a[0].role).toBe('user')
      for (let i = 0; i < a.length; i++) {
        for (const b of (a[i].content as Array<{ type: string; tool_use_id?: string }>).filter((x) => x.type === 'tool_result')) {
          const prev = a[i - 1].content as Array<{ type: string; id?: string }>
          expect(prev.some((x) => x.type === 'tool_use' && x.id === b.tool_use_id)).toBe(true)
        }
      }
    }
  })

  it('compacts by hand through a chosen message (with its tool results) and keeps what comes after', async () => {
    const msgs = [text('user', '查一下'), callMsg('t1'), resultMsg('t1', '结果'), text('assistant', '查到了'), text('user', '再看看'), text('assistant', '好')]
    const { runner, conv, summaryPrompts } = setup(msgs, small(), () => turn([]))
    const updated = await runner.compact('c1', msgs[1].id)
    expect(updated.messages[3].parts[0].type).toBe('compaction')
    const part = updated.messages[3].parts[0] as Extract<Part, { type: 'compaction' }>
    expect(part.trigger).toBe('manual')
    expect(part.covered).toBe(3)
    expect(summaryPrompts[0]).toContain('[Tool result] 结果')
    expect(summaryPrompts[0]).not.toContain('查到了')
    expect(C.contextView(conv.messages).slice(1)).toEqual(msgs.slice(3))
    // Before the latest compaction there is nothing left to compact.
    await expect(runner.compact('c1', msgs[0].id)).rejects.toThrow('没有可以压缩的内容')
  })

  it('compacts all but the newest messages when no message is chosen', async () => {
    const { runner, conv } = setup(longChat(8, 400), { compaction: { auto: true, threshold: 80, contextWindow: 20_000 } }, () => turn([]))
    const before = await runner.contextUsage('c1')
    await runner.compact('c1')
    const i = conv.messages.findIndex((m) => m.parts[0]?.type === 'compaction')
    expect(i).toBeGreaterThan(0)
    expect(conv.messages.length - i - 1).toBeGreaterThan(0)
    const usage = await runner.contextUsage('c1')
    expect(usage!.window).toBe(20_000)
    expect(usage!.tokens).toBeLessThan(before!.tokens)
  })

  it('refuses to compact while the conversation runs', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const { runner } = setup(longChat(2, 10), small(), async () => {
      await gate
      return turn([{ type: 'text', text: 'ok' }])
    })
    const p = runner.send('c1', [{ type: 'text', text: 'hi' }])
    await new Promise((r) => setTimeout(r, 10))
    await expect(runner.compact('c1')).rejects.toThrow('正在运行')
    release()
    await p
  })
})
