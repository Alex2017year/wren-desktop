import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { ChatMessage, Conversation, Part, Settings, ToolResultContent } from '../src/shared/types'

vi.mock('electron', () => ({}))
const { AgentRunner } = await import('../src/main/agent/runner')
const { NOT_EXECUTED_AFTER_FAILURE } = await import('../src/main/agent/providers/types')
type Provider = import('../src/main/agent/providers/types').Provider
type TurnInput = import('../src/main/agent/providers/types').TurnInput
type TurnOutput = import('../src/main/agent/providers/types').TurnOutput

const settings = { maxSteps: 10 } as Settings

function setup(turns: Array<(i: TurnInput) => TurnOutput | Promise<TurnOutput>>, opts: { computerUse?: boolean; failMember?: string } = {}) {
  const conv: Conversation = { id: 'c1', title: '新对话', createdAt: 0, updatedAt: 0, messages: [], computerUse: opts.computerUse ?? true }
  const ran: string[] = []
  let interrupt: (r: 'takeover' | 'stopped') => void = () => {}
  const computer = {
    beginTurn: (cb: typeof interrupt) => (interrupt = cb),
    ensure: vi.fn(async () => {}),
    run: vi.fn(async (member: string): Promise<ToolResultContent[]> => {
      ran.push(member)
      if (member === opts.failMember) throw new Error('boom')
      return [{ type: 'text', text: 'OK' }]
    }),
    setActivity: () => {},
    endTurn: vi.fn()
  }
  let i = 0
  const provider: Provider = {
    kind: 'anthropic',
    model: 'claude-opus-5-5',
    computerForm: 'toolset',
    runTurn: async (input) => turns[i++](input)
  }
  const echo = {
    name: 'echo',
    description: 'echo',
    group: 'control' as const,
    schema: z.object({ text: z.string() }),
    describe: () => 'echo',
    run: async (inp: { text: string }) => [{ type: 'text' as const, text: inp.text }]
  }
  const runner = new AgentRunner({
    store: { getConversation: async () => conv, saveConversation: async () => {}, getSettings: () => settings },
    provider: () => provider,
    tools: () => [echo as never],
    computer,
    emit: () => {},
    platform: 'darwin'
  })
  return { runner, conv, ran, computer, interrupt: (r: 'takeover' | 'stopped') => interrupt(r) }
}

const call = (id: string, name: string, input: unknown, toolset?: 'computer'): Part => ({ type: 'tool_call', id, name, input, ...(toolset ? { toolset } : {}) })
const turn = (parts: Part[], stop: TurnOutput['stopReason']): TurnOutput => ({ parts, stopReason: stop, meta: {} })
const results = (m: ChatMessage) => m.parts.filter((p) => p.type === 'tool_result') as Array<Extract<Part, { type: 'tool_result' }>>

describe('AgentRunner', () => {
  it('runs tool calls, stops a computer batch at the first failure, and ends on end_turn', async () => {
    const { runner, conv, ran } = setup(
      [
        () =>
          turn(
            [
              call('t1', 'screenshot', {}, 'computer'),
              call('t2', 'left_click', { coordinate: [10, 10] }, 'computer'),
              call('t3', 'type', { text: 'hi' }, 'computer'),
              call('t4', 'echo', { text: 'still runs' })
            ],
            'tool_use'
          ),
        (input) => {
          // The model sees every result before its next turn.
          expect(input.history.at(-1)!.parts).toHaveLength(4)
          return turn([{ type: 'text', text: '完成' }], 'end_turn')
        }
      ],
      { failMember: 'left_click' }
    )
    await runner.send('c1', [{ type: 'text', text: '帮我点一下' }])
    expect(ran).toEqual(['screenshot', 'left_click'])
    const r = results(conv.messages[2])
    expect(r.map((x) => !!x.isError)).toEqual([false, true, true, false])
    expect(r[1].content[0]).toEqual({ type: 'text', text: 'boom' })
    expect(r[2].content[0]).toEqual({ type: 'text', text: NOT_EXECUTED_AFTER_FAILURE })
    expect(r[2].toolset).toBe('computer')
    expect(r[3].content[0]).toEqual({ type: 'text', text: 'still runs' })
    expect(conv.messages.at(-1)!.parts[0]).toEqual({ type: 'text', text: '完成' })
    expect(conv.title).toBe('帮我点一下')
  })

  it('rejects invalid tool input without running the tool', async () => {
    const { runner, conv } = setup([
      () => turn([call('t1', 'echo', { nope: 1 })], 'tool_use'),
      () => turn([{ type: 'text', text: 'ok' }], 'end_turn')
    ])
    await runner.send('c1', [{ type: 'text', text: 'x' }])
    const r = results(conv.messages[2])
    expect(r[0].isError).toBe(true)
    expect((r[0].content[0] as { text: string }).text).toMatch(/Invalid input for echo/)
  })

  it('refuses computer actions when computer use is off', async () => {
    const { runner, conv, ran } = setup(
      [() => turn([call('t1', 'screenshot', {}, 'computer')], 'tool_use'), () => turn([{ type: 'text', text: 'ok' }], 'end_turn')],
      { computerUse: false }
    )
    await runner.send('c1', [{ type: 'text', text: 'x' }])
    expect(ran).toEqual([])
    expect(results(conv.messages[2])[0].isError).toBe(true)
  })

  it('stops when the user takes over the mouse and says so', async () => {
    let hook: (() => void) | undefined
    const s = setup([
      () => {
        hook?.()
        return turn([call('t1', 'screenshot', {}, 'computer'), call('t2', 'left_click', { coordinate: [1, 1] }, 'computer')], 'tool_use')
      },
      () => turn([{ type: 'text', text: 'should not run' }], 'end_turn')
    ])
    hook = () => s.interrupt('takeover')
    await s.runner.send('c1', [{ type: 'text', text: 'x' }])
    expect(s.ran).toEqual([])
    const r = results(s.conv.messages[2])
    expect(r.every((x) => x.isError)).toBe(true)
    const last = s.conv.messages.at(-1)!.parts[0] as { type: string; text: string }
    expect(last.text).toMatch(/你移动了鼠标/)
    expect(s.computer.endTurn).toHaveBeenCalled()
    expect(s.runner.isRunning('c1')).toBe(false)
  })

  it('answers dangling tool calls left by a crash before the next request', async () => {
    const s = setup([() => turn([{ type: 'text', text: 'ok' }], 'end_turn')])
    s.conv.messages.push({ id: 'old', role: 'assistant', createdAt: 0, parts: [call('d1', 'echo', { text: 'x' })] })
    await s.runner.send('c1', [{ type: 'text', text: 'again' }])
    expect(results(s.conv.messages[1])[0]).toMatchObject({ toolCallId: 'd1', isError: true })
  })

  it('guide mode looks but refuses to act, and starts a read-only session', async () => {
    const s = setup([
      () => turn([call('g1', 'screenshot', {}, 'computer'), call('g2', 'left_click', { coordinate: [5, 5] }, 'computer')], 'tool_use'),
      () => turn([{ type: 'text', text: '点右上角的图标' }], 'end_turn')
    ])
    s.conv.guide = true
    await s.runner.send('c1', [{ type: 'text', text: '蓝牙在哪里开' }])
    expect(s.ran).toEqual(['screenshot'])
    expect(s.computer.ensure).toHaveBeenCalledWith(expect.any(String), { readOnly: true })
    const r = results(s.conv.messages[2])
    expect(r[1]).toMatchObject({ toolCallId: 'g2', isError: true })
    expect(JSON.stringify(r[1])).toContain('Guide mode')
  })
})
