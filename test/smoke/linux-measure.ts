// Measures what changed for computer use and voice control, on a real Linux X11 desktop in real
// Electron, with a scripted model in place of the API (no key needed, same every run):
//  1. Agent: a 10-action task in gedit. "Before" = no automatic screenshot and no pruning, with a
//     model that takes a screenshot after each action as the old prompt told it to.
//  2. Voice planner: 8 turns, then a turn that opens another app and keeps clicking by element
//     number from the old screenshot.
// Prints MEASURE lines.
import { app, screen } from 'electron'
import { randomUUID } from 'node:crypto'
import type { ChatMessage, Conversation, Part, Settings, ToolResultContent } from '@shared/types'
import { LinuxHelper } from '../../src/main/computer/linux/linuxHelper'
import { ScreenCapturer } from '../../src/main/computer/screen'
import { ComputerDriver, type ComputerMember } from '../../src/main/computer/driver'
import { AgentRunner } from '../../src/main/agent/runner'
import { countToolImages } from '../../src/main/agent/history'
import type { Provider, TurnInput } from '../../src/main/agent/providers/types'
import { runPlanner } from '../../src/main/voice/planner'
import { LineExecutor } from '../../src/main/voice/lineExecutor'
import type { AXTree } from '../../src/main/computer/desktopHelper'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const bytesOf = (msgs: ChatMessage[]): number => JSON.stringify(msgs).length
function imagesIn(msgs: ChatMessage[]): number {
  let n = countToolImages(msgs)
  for (const m of msgs) for (const p of m.parts) if (p.type === 'image') n++
  return n
}

// The task: the actions a model would take, in order.
const ACTIONS: Array<[ComputerMember, Record<string, unknown>]> = [
  ['left_click', { coordinate: [640, 420] }],
  ['type', { text: 'Weekly report' }],
  ['key', { text: 'return' }],
  ['type', { text: '1. Deposits are up' }],
  ['key', { text: 'return' }],
  ['type', { text: '2. Two incidents closed' }],
  ['key', { text: 'cmd+a' }],
  ['key', { text: 'cmd+c' }],
  ['left_click', { coordinate: [640, 500] }],
  ['key', { text: 'cmd+v' }]
]

async function agentRun(helper: LinuxHelper, capturer: ScreenCapturer, optimized: boolean) {
  const driver = new ComputerDriver(helper, capturer, { agentMouseStart: () => {}, agentMouseEnd: () => {} })
  const conv: Conversation = { id: randomUUID(), title: 't', createdAt: 0, updatedAt: 0, messages: [], computerUse: true }
  const requests: Array<{ images: number; bytes: number }> = []
  let next = 0
  const provider: Provider = {
    kind: 'anthropic',
    model: 'scripted',
    computerForm: 'toolset',
    runTurn: async (input: TurnInput) => {
      requests.push({ images: imagesIn(input.history), bytes: bytesOf(input.history) })
      const last = input.history[input.history.length - 1]
      const lastResult = last.parts.find((p) => p.type === 'tool_result') as Extract<Part, { type: 'tool_result' }> | undefined
      const sawScreen = !lastResult || lastResult.content.some((c) => c.type === 'image')
      // Like the old prompt asked: look after every action before the next one.
      if (!sawScreen) return { parts: [{ type: 'tool_call', id: randomUUID(), name: 'screenshot', input: {}, toolset: 'computer' }], stopReason: 'tool_use', meta: {} }
      if (next >= ACTIONS.length) return { parts: [{ type: 'text', text: 'Done.' }], stopReason: 'end_turn', meta: {} }
      const [member, inp] = ACTIONS[next++]
      return { parts: [{ type: 'tool_call', id: randomUUID(), name: member, input: inp, toolset: 'computer' }], stopReason: 'tool_use', meta: {} }
    }
  }
  const runner = new AgentRunner({
    store: { getConversation: async () => conv, saveConversation: async () => {}, getSettings: () => ({ maxSteps: 60 }) as Settings },
    provider: () => provider,
    tools: () => [],
    computer: {
      beginTurn: () => {},
      ensure: async () => {},
      run: (m: ComputerMember, i: unknown, s: AbortSignal): Promise<ToolResultContent[]> => driver.run(m, i, s),
      setActivity: () => {},
      endTurn: () => {}
    },
    emit: () => {},
    platform: 'linux',
    autoScreenshot: optimized,
    keepScreenshots: optimized ? undefined : 1e9
  })
  const t = Date.now()
  await runner.send(conv.id, [{ type: 'text', text: 'write the report' }])
  const ms = Date.now() - t
  const last = requests[requests.length - 1]
  const maxBytes = Math.max(...requests.map((r) => r.bytes))
  const total = requests.reduce((a, r) => a + r.bytes, 0)
  console.log(`MEASURE agent ${optimized ? 'after ' : 'before'} model_calls=${requests.length} images_in_last_request=${last.images} max_request_KB=${Math.round(maxBytes / 1024)} total_sent_KB=${Math.round(total / 1024)} local_ms=${ms}`)
  await helper.call('key', { combo: 'ctrl+a' })
  await helper.call('key', { combo: 'BackSpace' })
}

async function plannerRun(helper: LinuxHelper, capturer: ScreenCapturer, optimized: boolean) {
  await helper.call('open_app', { app: 'gedit' }, 15000)
  await sleep(500)
  const executor = new LineExecutor({ helper, confirm: async () => true, target: 'gedit', mode: 'drive' })
  const requests: Array<{ images: number; bytes: number }> = []
  const tables: string[] = []
  let turn = 0
  /** Lines that aimed at the screenshot but ran after `open` had changed the window in front. */
  let staleRuns = 0
  let openedThisTurn = false
  const provider: Provider = {
    kind: 'anthropic',
    model: 'scripted',
    computerForm: 'toolset',
    runTurn: async (input: TurnInput) => {
      turn++
      openedThisTurn = false
      requests.push({ images: imagesIn(input.history), bytes: bytesOf(input.history) })
      const lastUser = input.history[input.history.length - 1]
      const table = lastUser.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).find((t) => t.startsWith('Frontmost app:')) ?? ''
      tables.push(table.split('\n')[0])
      let text: string
      if (turn <= 8) text = `type "line ${turn}"\npress return`
      else if (turn === 9) {
        // Opens another app, then keeps aiming at the old screenshot (#1 was gedit's first element).
        text = 'open "Fake Lark"\nclick #1\nclick 300 300'
      } else text = 'done "ok"'
      const parts: Part[] = [{ type: 'text', text }]
      input.onPartial?.(parts)
      return { parts, stopReason: 'end_turn', meta: {} }
    }
  }
  const t = Date.now()
  const r = await runPlanner('write lines', {
    provider: () => provider,
    capture: () => capturer.screenshot(),
    axTree: () => helper.call<AXTree>('ax_tree', { app: optimized ? (executor.currentApp ?? '') : 'gedit', maxDepth: 18, maxNodes: 400 }, 8000),
    exec: async (cmd, ctx) => {
      if (cmd.verb === 'open') openedThisTurn = true
      else if ((cmd.verb === 'press_el' || cmd.verb === 'click') && openedThisTurn) staleRuns++
      return executor.run(cmd, ctx)
    },
    signal: new AbortController().signal,
    settleMs: 250,
    maxTurns: 12,
    platform: 'linux',
    keepFrames: optimized ? 2 : 1e9,
    frameKey: optimized
      ? async () => {
          const f = await helper.call<{ id: string; pid: number; app: string }>('front')
          return `${f.app}#${f.pid}#${f.id}`
        }
      : undefined
  })
  const ms = Date.now() - t
  const last = requests[requests.length - 1]
  console.log(
    `MEASURE planner ${optimized ? 'after ' : 'before'} turns=${r.turns} images_in_last_request=${last.images} max_request_KB=${Math.round(Math.max(...requests.map((x) => x.bytes)) / 1024)} total_sent_KB=${Math.round(requests.reduce((a, x) => a + x.bytes, 0) / 1024)} stale_lines_held=${r.staleLines ?? 0} lines_run_on_stale_frame=${staleRuns} table_after_open="${tables[9] ?? ''}" local_ms=${ms}`
  )
  await helper.call('open_app', { app: 'gedit' }, 15000)
  await helper.call('key', { combo: 'ctrl+a' })
  await helper.call('key', { combo: 'BackSpace' })
}

app.whenReady().then(async () => {
  const extraApps = process.env.WREN_TEST_APPDIR
  const helper = new LinuxHelper({
    scale: () => screen.getPrimaryDisplay().scaleFactor,
    ...(extraApps ? { appDirs: [extraApps, '/usr/share/applications'] } : {})
  })
  const capturer = new ScreenCapturer(() => 1280)
  try {
    await helper.call('open_app', { app: 'gedit' }, 15000)
    await sleep(800)
    await agentRun(helper, capturer, false)
    await agentRun(helper, capturer, true)
    await plannerRun(helper, capturer, false)
    await helper.call('key', { combo: 'ctrl+q' }).catch(() => undefined) // close Fake Lark
    await sleep(800)
    await plannerRun(helper, capturer, true)
  } catch (e) {
    console.log('MEASURE error', (e as Error).stack)
  } finally {
    helper.stop()
    app.exit(0)
  }
})
