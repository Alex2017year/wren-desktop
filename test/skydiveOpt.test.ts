// The Skydive-style optimizations: screenshot pruning, automatic screenshot after actions,
// accessibility-tree pruning, and the voice planner's frame fence.
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { ChatMessage, Conversation, Part, Settings, ToolResultContent } from '../src/shared/types'

vi.mock('electron', () => ({}))
const { AgentRunner } = await import('../src/main/agent/runner')
const { pruneOldScreenshots, countToolImages, OLD_SCREENSHOT_NOTE } = await import('../src/main/agent/history')
const { pruneAXTree, formatAXTree } = await import('../src/main/computer/axFormat')
const { runPlanner, pruneFrames, plannerSystem, OLD_FRAME_NOTE, PLANNER_SYSTEM } = await import('../src/main/voice/planner')
type Provider = import('../src/main/agent/providers/types').Provider
type TurnInput = import('../src/main/agent/providers/types').TurnInput
type TurnOutput = import('../src/main/agent/providers/types').TurnOutput

const img = { mediaType: 'image/jpeg' as const, data: 'AAAA' }
const shotResult = (id: string): ChatMessage => ({
  id,
  role: 'user',
  createdAt: 0,
  parts: [{ type: 'tool_result', toolCallId: id, name: 'screenshot', toolset: 'computer', content: [{ type: 'image', image: img }] }]
})

describe('pruneOldScreenshots', () => {
  it('keeps the newest screenshots and replaces older ones with a note, in steps', () => {
    const msgs = Array.from({ length: 8 }, (_, i) => shotResult(`m${i}`))
    const out = pruneOldScreenshots(msgs, 3, 3)
    // 8 images, keep 3: remove floor(5/3)*3 = 3, so 5 stay.
    expect(countToolImages(out)).toBe(5)
    expect(JSON.stringify(out[0])).toContain(OLD_SCREENSHOT_NOTE)
    expect(out[7]).toBe(msgs[7])
    // The stored history is untouched.
    expect(countToolImages(msgs)).toBe(8)
  })

  it('leaves short histories and images the user attached alone', () => {
    const user: ChatMessage = { id: 'u', role: 'user', createdAt: 0, parts: [{ type: 'image', image: img }] }
    const msgs = [user, shotResult('a'), shotResult('b')]
    expect(pruneOldScreenshots(msgs, 3, 3)).toBe(msgs)
    const many = [user, ...Array.from({ length: 9 }, (_, i) => shotResult(`m${i}`))]
    const out = pruneOldScreenshots(many, 3, 3)
    expect(out[0]).toBe(user)
    expect(countToolImages(out)).toBe(3)
  })

  it('removes the same images on consecutive turns until the next step (cache stays valid)', () => {
    const msgs = Array.from({ length: 7 }, (_, i) => shotResult(`m${i}`))
    const a = pruneOldScreenshots(msgs, 3, 3)
    const b = pruneOldScreenshots([...msgs, shotResult('m7')], 3, 3)
    expect(JSON.stringify(a.slice(0, 7))).toBe(JSON.stringify(b.slice(0, 7)))
  })
})

describe('automatic screenshot after computer actions', () => {
  const settings = { maxSteps: 10 } as Settings
  function setup(turns: Array<(i: TurnInput) => TurnOutput>, opts: { autoScreenshot?: boolean } = {}) {
    const conv: Conversation = { id: 'c', title: 't', createdAt: 0, updatedAt: 0, messages: [], computerUse: true }
    const ran: string[] = []
    const computer = {
      beginTurn: () => {},
      ensure: async () => {},
      run: vi.fn(async (m: string): Promise<ToolResultContent[]> => {
        ran.push(m)
        return m === 'screenshot' ? [{ type: 'image', image: img }] : [{ type: 'text', text: 'OK' }]
      }),
      setActivity: () => {},
      endTurn: () => {}
    }
    let i = 0
    const provider: Provider = { kind: 'anthropic', model: 'm', computerForm: 'toolset', runTurn: async (inp) => turns[i++](inp) }
    const echo = {
      name: 'echo', description: 'echo', group: 'control' as const, schema: z.object({ text: z.string() }),
      describe: () => 'echo', run: async (inp: { text: string }) => [{ type: 'text' as const, text: inp.text }]
    }
    const runner = new AgentRunner({
      store: { getConversation: async () => conv, saveConversation: async () => {}, getSettings: () => settings },
      provider: () => provider,
      tools: () => [echo as never],
      computer,
      emit: () => {},
      platform: 'darwin',
      sleep: async () => {},
      ...opts
    })
    return { runner, conv, ran }
  }
  const call = (id: string, name: string, input: unknown, toolset?: 'computer'): Part => ({ type: 'tool_call', id, name, input, ...(toolset ? { toolset } : {}) })
  const end: TurnOutput = { parts: [{ type: 'text', text: 'done' }], stopReason: 'end_turn', meta: {} }

  it('adds one screenshot to the last action of a batch', async () => {
    const { runner, conv, ran } = setup([
      () => ({ parts: [call('1', 'left_click', { coordinate: [1, 1] }, 'computer'), call('2', 'type', { text: 'hi' }, 'computer')], stopReason: 'tool_use', meta: {} }),
      () => end
    ])
    await runner.send(conv.id, [{ type: 'text', text: 'go' }])
    expect(ran).toEqual(['left_click', 'type', 'screenshot'])
    const results = conv.messages[2].parts as Array<Extract<Part, { type: 'tool_result' }>>
    expect(results[0].content).toEqual([{ type: 'text', text: 'OK' }])
    expect(results[1].content.some((c) => c.type === 'image')).toBe(true)
  })

  it('does not add one after a screenshot, after a failure, or when turned off', async () => {
    const a = setup([() => ({ parts: [call('1', 'screenshot', {}, 'computer')], stopReason: 'tool_use', meta: {} }), () => end])
    await a.runner.send(a.conv.id, [{ type: 'text', text: 'go' }])
    expect(a.ran).toEqual(['screenshot'])

    const b = setup([() => ({ parts: [call('1', 'key', { text: 'return' }, 'computer')], stopReason: 'tool_use', meta: {} }), () => end], { autoScreenshot: false })
    await b.runner.send(b.conv.id, [{ type: 'text', text: 'go' }])
    expect(b.ran).toEqual(['key'])

    const c = setup([
      () => ({ parts: [call('1', 'key', { text: 'return' }, 'computer'), call('2', 'echo', { text: 'x' })], stopReason: 'tool_use', meta: {} }),
      () => end
    ])
    await c.runner.send(c.conv.id, [{ type: 'text', text: 'go' }])
    // A non-computer tool came last: the batch's last result is not a computer action.
    expect(c.ran).toEqual(['key'])
  })

  it('sends only the newest screenshots to the model', async () => {
    const seen: number[] = []
    const turns: Array<(i: TurnInput) => TurnOutput> = []
    for (let k = 0; k < 8; k++) {
      turns.push((inp) => {
        seen.push(countToolImages(inp.history))
        return { parts: [call(`c${k}`, 'key', { text: 'tab' }, 'computer')], stopReason: 'tool_use', meta: {} }
      })
    }
    turns.push((inp) => {
      seen.push(countToolImages(inp.history))
      return end
    })
    const { runner, conv } = setup(turns)
    await runner.send(conv.id, [{ type: 'text', text: 'go' }])
    expect(Math.max(...seen)).toBeLessThanOrEqual(5)
    expect(countToolImages(conv.messages)).toBe(8)
  })
})

describe('accessibility tree pruning', () => {
  const tree = {
    app: { name: 'gedit', pid: 1, bundleId: 'gedit' },
    truncated: false,
    nodes: [
      { ref: 'a1.0', depth: 0, role: 'AXWindow', title: 'Doc' },
      { ref: 'a1.1', depth: 1, role: 'AXGroup' },
      { ref: 'a1.2', depth: 2, role: 'AXSplitGroup', actions: ['dodefault', 'showcontextmenu'] },
      { ref: 'a1.3', depth: 3, role: 'AXButton', title: 'Save', actions: ['AXPress'] },
      { ref: 'a1.4', depth: 4, role: 'AXStaticText', value: 'Save' },
      { ref: 'a1.5', depth: 3, role: 'AXScrollArea' },
      { ref: 'a1.6', depth: 4, role: 'AXTextArea', value: 'hello', focused: true },
      { ref: 'a1.7', depth: 1, role: 'AXGroup', title: 'Sidebar' },
      { ref: 'a1.8', depth: 2, role: 'AXButton', title: 'Open' }
    ]
  }
  it('drops unlabeled containers, lifts their children and drops repeated labels', () => {
    const out = pruneAXTree(tree.nodes)
    expect(out.map((n) => [n.ref, n.depth])).toEqual([
      ['a1.0', 0], ['a1.3', 1], ['a1.6', 1], ['a1.7', 1], ['a1.8', 2]
    ])
  })
  it('formats the pruned tree by default and the full one on request', () => {
    expect(formatAXTree(tree).split('\n')).toHaveLength(6)
    expect(formatAXTree(tree, undefined, { prune: false }).split('\n')).toHaveLength(10)
  })
})

describe('voice planner: frames and the frame fence', () => {
  const geometry = { displayId: 1, width: 1000, height: 600, originX: 0, originY: 0, scaleX: 1, scaleY: 1 } as never
  const frame = async () => ({ image: img, geometry })
  const replyWith = (replies: string[], seen: TurnInput[] = []): Provider => {
    let i = 0
    return {
      kind: 'anthropic', model: 'm', computerForm: 'toolset',
      runTurn: async (input) => {
        seen.push(input)
        const text = replies[i++] ?? 'done "?"'
        input.onPartial([{ type: 'text', text }])
        return { parts: [{ type: 'text', text }], stopReason: 'end_turn', meta: {} }
      }
    }
  }

  it('holds back lines aimed at the old screenshot once the window in front changed', async () => {
    let front = 'gedit#1#0x1'
    const ran: string[] = []
    const seen: TurnInput[] = []
    const provider = replyWith(['open "Lark"\nclick 10 10\ntype "x"', 'click 20 20\ndone "ok"'], seen)
    const r = await runPlanner('open lark and click', {
      provider: () => provider,
      capture: frame,
      axTree: async () => null,
      exec: async (cmd) => {
        ran.push(cmd.verb)
        if (cmd.verb === 'open') front = 'lark#2#0x2'
        return 'ok'
      },
      frameKey: async () => front,
      signal: new AbortController().signal
    })
    expect(ran).toEqual(['open', 'click'])
    expect(r.staleLines).toBe(1)
    const note = JSON.stringify(seen[1].history)
    expect(note).toContain('window in front changed')
  })

  it('lets lines run when the window did not change, and the first line always', async () => {
    const ran: string[] = []
    const provider = replyWith(['click 10 10\nclick 20 20\ndone "ok"'])
    await runPlanner('click twice', {
      provider: () => provider,
      capture: frame,
      axTree: async () => null,
      exec: async (cmd) => (ran.push(cmd.verb), 'ok'),
      frameKey: async () => 'same',
      signal: new AbortController().signal
    })
    expect(ran).toEqual(['click', 'click'])
  })

  it('keeps only the newest frames and drops old element tables', () => {
    const msg = (i: number): ChatMessage => ({
      id: `u${i}`, role: 'user', createdAt: 0,
      parts: [{ type: 'text', text: `turn ${i}` }, { type: 'image', image: img }, { type: 'text', text: `Frontmost app: X\n#1 button "A" at 1,1` }]
    })
    const reply = (i: number): ChatMessage => ({ id: `a${i}`, role: 'assistant', createdAt: 0, parts: [{ type: 'text', text: 'click #1' }] })
    const h = [msg(1), reply(1), msg(2), reply(2), msg(3), reply(3), msg(4)]
    const out = pruneFrames(h, 2, 2)
    expect(JSON.stringify(out[0])).toContain(OLD_FRAME_NOTE)
    expect(JSON.stringify(out[0])).not.toContain('Frontmost app')
    expect(out[4]).toBe(h[4])
    expect(out[6]).toBe(h[6])
  })

  it('tells a Linux model to use ctrl shortcuts', () => {
    expect(plannerSystem('darwin')).toBe(PLANNER_SYSTEM)
    const linux = plannerSystem('linux')
    expect(linux).toContain("the user's Linux computer")
    expect(linux).toContain('ctrl+l')
    expect(linux).not.toContain('cmd+space')
  })
})
