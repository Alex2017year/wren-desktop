import { describe, expect, it, vi } from 'vitest'
import type { Part } from '../src/shared/types'

vi.mock('electron', () => ({}))
const { runPlanner, elementTable } = await import('../src/main/voice/planner')
type Provider = import('../src/main/agent/providers/types').Provider
type TurnInput = import('../src/main/agent/providers/types').TurnInput
type LineCommand = import('../src/main/voice/lineCommands').LineCommand

const geometry = { displayId: 1, width: 1000, height: 600, originX: 0, originY: 0, scaleX: 1, scaleY: 1 } as never
const frame = async () => ({ image: { mediaType: 'image/jpeg' as const, data: 'AAAA' }, geometry })

/** A provider that streams each reply in small chunks through onPartial, like the real adapters. */
function streaming(replies: string[], seen: TurnInput[] = []): Provider {
  let i = 0
  return {
    kind: 'deepseek',
    model: 'deepseek-flash',
    computerForm: 'single',
    runTurn: async (input) => {
      seen.push(input)
      const reply = replies[i++] ?? 'done "?"'
      let text = ''
      for (const ch of reply.match(/[\s\S]{1,4}/g) ?? []) {
        if (input.signal.aborted) throw new Error('aborted')
        text += ch
        input.onPartial([{ type: 'thinking', text: 'plan' }, { type: 'text', text }])
        await new Promise((r) => setTimeout(r, 1))
      }
      const parts: Part[] = [{ type: 'thinking', text: 'plan' }, { type: 'text', text }]
      return { parts, stopReason: 'end_turn', meta: {} }
    }
  }
}

describe('streaming line planner', () => {
  it('runs each line while the reply is still streaming, then stops at done', async () => {
    const events: string[] = []
    let streamedAll = false
    const provider = streaming(['click 10 20\ntype "hi"\npress return\ndone "发好了"'])
    const wrapped: Provider = {
      ...provider,
      runTurn: async (input) => {
        const out = await provider.runTurn({ ...input, onPartial: (p: Part[]) => input.onPartial(p) })
        streamedAll = true
        return out
      }
    }
    const exec = vi.fn(async (c: LineCommand) => {
      events.push(`${c.verb}${streamedAll ? ' (after stream)' : ''}`)
      return 'ok'
    })
    const r = await runPlanner('发个 hi', { provider: () => wrapped, capture: frame, axTree: async () => null, exec, signal: new AbortController().signal })
    expect(r).toMatchObject({ done: true, summary: '发好了', turns: 1 })
    expect(events[0]).toBe('click') // the first click ran before the reply finished
    expect(events.map((e) => e.split(' ')[0])).toEqual(['click', 'type', 'press'])
  })

  it('looks again after a turn without done, and tells the model what ran', async () => {
    const seen: TurnInput[] = []
    const exec = vi.fn(async () => 'ok')
    const prov = streaming(['press cmd+t\n', 'done "好了"'], seen)
    const r = await runPlanner('打开新标签页', {
      provider: () => prov,
      capture: frame,
      axTree: async () => null,
      exec,
      signal: new AbortController().signal
    })
    expect(r.turns).toBe(2)
    const second = JSON.stringify(seen[1].history)
    expect(second).toContain('press cmd+t')
    expect(second).toContain('ok')
    // The reply of turn 1, thinking included, is replayed (DeepSeek needs reasoning_content back).
    expect(seen[1].history.some((m) => m.role === 'assistant' && m.parts.some((p) => p.type === 'thinking'))).toBe(true)
  })

  it('stops the turn at the first failed line and reports it', async () => {
    const exec = vi.fn(async (c: LineCommand) => {
      if (c.verb === 'click') throw new Error('nothing there')
      return 'ok'
    })
    const seen: TurnInput[] = []
    const prov = streaming(['click 10 20\ntype "a"\n', 'done "停下了"'], seen)
    await runPlanner('x', {
      provider: () => prov,
      capture: frame,
      axTree: async () => null,
      exec,
      signal: new AbortController().signal
    })
    expect(exec).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(seen[1].history)).toContain('nothing there')
  })

  it('treats a reply with no commands as an answer', async () => {
    const exec = vi.fn(async () => 'ok')
    const prov = streaming(['右上角显示 10:42。', '右上角显示 10:42。'])
    const r = await runPlanner('现在几点', { provider: () => prov, capture: frame, axTree: async () => null, exec, signal: new AbortController().signal })
    expect(r).toMatchObject({ done: true, summary: '右上角显示 10:42。' })
    expect(exec).not.toHaveBeenCalled()
  })

  it('runs tool-call markup the model wrote as text', async () => {
    const exec = vi.fn(async () => 'ok')
    const dsml = '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="click">\n<｜｜DSML｜｜ parameter name="x" string="false">104</｜｜DSML｜｜ parameter>\n<｜｜DSML｜｜ parameter name="y" string="false">318</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>'
    const prov = streaming([dsml, 'done "好了"'])
    const r = await runPlanner('点一下', { provider: () => prov, capture: frame, axTree: async () => null, exec, signal: new AbortController().signal })
    expect(exec).toHaveBeenCalledWith({ verb: 'click', x: 104, y: 318, button: 'left', count: 1 }, expect.anything())
    expect(r).toMatchObject({ done: true, summary: '好了' })
  })

  it('asks once for commands when the model only describes what to do', async () => {
    const exec = vi.fn(async () => 'ok')
    const seen: TurnInput[] = []
    const prov = streaming(['Press Cmd+T to open a new tab.', 'press cmd+t\ndone "开好了"'], seen)
    const r = await runPlanner('开个新标签页', { provider: () => prov, capture: frame, axTree: async () => null, exec, signal: new AbortController().signal })
    expect(exec).toHaveBeenCalledOnce()
    expect(JSON.stringify(seen[1].history)).toContain('no command lines')
    expect(r).toMatchObject({ done: true, summary: '开好了', turns: 2 })
  })

  it('passes say lines to the bar and gives up after the turn limit', async () => {
    const say = vi.fn()
    const r = await runPlanner('x', {
      provider: () => streaming(['say "正在找"\nwait 1\n', 'wait 1\n', 'wait 1\n']),
      capture: frame,
      axTree: async () => null,
      exec: async () => 'ok',
      say,
      maxTurns: 2,
      signal: new AbortController().signal
    })
    expect(say).toHaveBeenCalledWith('正在找')
    expect(r).toMatchObject({ done: false, turns: 2 })
  })
})

describe('element table', () => {
  it('numbers actionable elements with screenshot-space centers and keeps their refs', () => {
    const t = elementTable(
      {
        app: { name: 'Safari', pid: 1, bundleId: 'com.apple.Safari' },
        truncated: false,
        nodes: [
          { ref: 'a1.1', depth: 0, role: 'AXWindow', title: 'Safari' },
          { ref: 'a1.2', depth: 1, role: 'AXButton', title: '新建标签页', frame: { x: 100, y: 10, width: 20, height: 20 }, actions: ['AXPress'] },
          { ref: 'a1.3', depth: 1, role: 'AXTextField', description: '地址', frame: { x: 200, y: 10, width: 300, height: 20 } },
          { ref: 'a1.4', depth: 1, role: 'AXStaticText', value: 'hello', frame: { x: 0, y: 0, width: 5, height: 5 } }
        ]
      },
      geometry
    )
    expect(t.text).toContain('#1 button "新建标签页" at 110,20')
    expect(t.text).toContain('#2 text field "地址" at 350,20')
    expect(t.text).not.toContain('hello')
    expect(t.refs.get(1)).toBe('a1.2')
    expect(t.refs.get(2)).toBe('a1.3')
  })
})
