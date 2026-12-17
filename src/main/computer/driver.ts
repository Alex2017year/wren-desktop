import { z } from 'zod'
import type { ToolResultContent } from '@shared/types'
import type { DesktopHelper } from './desktopHelper'
import type { ScreenCapturer } from './screen'
import { toScreenPoint, toShotPoint } from './geometry'
import { sleep } from '../tools/browserTools'

// The member actions of Anthropic's computer toolset (computer_toolset_20260801). The same
// vocabulary is offered to other providers as a single `computer` function tool with an
// `action` field, so one driver serves both.

const point = z.tuple([z.number(), z.number()])
const modifiers = z.string().describe('Modifier keys held during the action, e.g. "shift" or "cmd+shift"')

export const MEMBER_SCHEMAS = {
  screenshot: z.object({}),
  zoom: z.object({ region: z.tuple([z.number(), z.number(), z.number(), z.number()]) }),
  left_click: z.object({ coordinate: point.optional(), text: modifiers.optional() }),
  right_click: z.object({ coordinate: point.optional(), text: modifiers.optional() }),
  middle_click: z.object({ coordinate: point.optional(), text: modifiers.optional() }),
  double_click: z.object({ coordinate: point.optional(), text: modifiers.optional() }),
  triple_click: z.object({ coordinate: point.optional(), text: modifiers.optional() }),
  left_click_drag: z.object({ start_coordinate: point, coordinate: point, text: modifiers.optional() }),
  mouse_move: z.object({ coordinate: point }),
  left_mouse_down: z.object({}),
  left_mouse_up: z.object({}),
  cursor_position: z.object({}),
  scroll: z.object({
    scroll_direction: z.enum(['up', 'down', 'left', 'right']),
    scroll_amount: z.number().int().min(1).max(100),
    coordinate: point.optional(),
    text: modifiers.optional()
  }),
  type: z.object({ text: z.string() }),
  key: z.object({ text: z.string().min(1), repeat: z.number().int().min(1).max(100).optional() }),
  hold_key: z.object({ text: z.string().min(1), duration: z.number().min(0).max(300) }),
  wait: z.object({ duration: z.number().min(0).max(300) })
} as const

export type ComputerMember = keyof typeof MEMBER_SCHEMAS
export const COMPUTER_MEMBERS = Object.keys(MEMBER_SCHEMAS) as ComputerMember[]

/** Members that move or press the mouse (used to tell the agent's moves from the user's). */
const MOUSE_MEMBERS = new Set<ComputerMember>([
  'left_click', 'right_click', 'middle_click', 'double_click', 'triple_click', 'left_click_drag',
  'mouse_move', 'scroll', 'left_mouse_down', 'left_mouse_up'
])

/** Single-tool form for providers without the computer toolset. */
export const COMPUTER_TOOL_SCHEMA = z.object({
  action: z.enum(COMPUTER_MEMBERS as [ComputerMember, ...ComputerMember[]]),
  coordinate: point.optional().describe('[x, y] in screenshot pixels'),
  start_coordinate: point.optional().describe('Drag start [x, y]'),
  region: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional().describe('zoom: [x0, y0, x1, y1]'),
  text: z.string().optional().describe('type: text; key/hold_key: key combo like "cmd+c"; clicks/scroll: modifier keys'),
  scroll_direction: z.enum(['up', 'down', 'left', 'right']).optional(),
  scroll_amount: z.number().int().min(1).max(100).optional(),
  repeat: z.number().int().min(1).max(100).optional(),
  duration: z.number().min(0).max(300).optional()
})

export function describeMember(member: string, input: Record<string, unknown>): string {
  const c = input.coordinate as number[] | undefined
  const at = c ? ` (${c[0]}, ${c[1]})` : ''
  switch (member) {
    case 'screenshot': return '截屏'
    case 'zoom': return '放大查看'
    case 'left_click': return `点击${at}`
    case 'right_click': return `右键${at}`
    case 'double_click': return `双击${at}`
    case 'triple_click': return `三击${at}`
    case 'middle_click': return `中键${at}`
    case 'left_click_drag': return `拖动到${at}`
    case 'mouse_move': return `移动鼠标${at}`
    case 'scroll': return `滚动 ${String(input.scroll_direction)}`
    case 'type': return `输入 "${String(input.text ?? '').slice(0, 24)}"`
    case 'key': return `按键 ${String(input.text)}`
    case 'hold_key': return `按住 ${String(input.text)}`
    case 'wait': return `等待 ${String(input.duration)}s`
    case 'cursor_position': return '读取鼠标位置'
    default: return member
  }
}

export interface DriverHooks {
  /** Called right before/after the agent moves or presses the mouse. */
  agentMouseStart: () => void
  agentMouseEnd: (globalPoint: { x: number; y: number } | null) => void
  /** Shows where a click, drag or scroll is about to land (global points); resolves when it may run. */
  beforeAct?: (globalPoint: { x: number; y: number }, label: string) => Promise<void>
}

/** Members whose target the companion overlay marks before they run. */
const MARKED_MEMBERS = new Set<ComputerMember>([
  'left_click', 'right_click', 'middle_click', 'double_click', 'triple_click', 'left_click_drag', 'scroll'
])

/** Executes computer member actions on the Mac through the macctl helper and screen capturer. */
export class ComputerDriver {
  constructor(
    private helper: DesktopHelper,
    private capturer: ScreenCapturer,
    private hooks: DriverHooks
  ) {}

  async run(member: ComputerMember, rawInput: unknown, signal: AbortSignal): Promise<ToolResultContent[]> {
    const parsed = MEMBER_SCHEMAS[member].safeParse(rawInput ?? {})
    if (!parsed.success) throw new Error(`Invalid input for ${member}: ${parsed.error.message}`)
    const input = parsed.data as Record<string, unknown>
    const g = this.capturer.geometry()
    const pt = (c: unknown): { x: number; y: number } | undefined =>
      Array.isArray(c) ? toScreenPoint(g, c as [number, number]) : undefined

    const isMouse = MOUSE_MEMBERS.has(member)
    let lastPoint: { x: number; y: number } | null = null
    if (this.hooks.beforeAct && MARKED_MEMBERS.has(member)) {
      const target = pt(member === 'left_click_drag' ? input.start_coordinate : input.coordinate)
      if (target) await this.hooks.beforeAct(target, describeMember(member, input))
    }
    if (isMouse) this.hooks.agentMouseStart()
    try {
      switch (member) {
        case 'screenshot': {
          const { image } = await this.capturer.screenshot()
          return [{ type: 'image', image }]
        }
        case 'zoom': {
          const image = await this.capturer.zoom(input.region as [number, number, number, number])
          return [{ type: 'image', image }]
        }
        case 'left_click':
        case 'right_click':
        case 'middle_click':
        case 'double_click':
        case 'triple_click': {
          const p = pt(input.coordinate)
          const button = member === 'right_click' ? 'right' : member === 'middle_click' ? 'middle' : 'left'
          const count = member === 'double_click' ? 2 : member === 'triple_click' ? 3 : 1
          const r = await this.helper.call<{ x: number; y: number }>('click', {
            x: p?.x, y: p?.y, button, count, modifiers: input.text ?? ''
          })
          lastPoint = r
          return [{ type: 'text', text: 'OK' }]
        }
        case 'left_click_drag': {
          const from = pt(input.start_coordinate)!
          const to = pt(input.coordinate)!
          await this.helper.call('drag', { from, to, modifiers: input.text ?? '' })
          lastPoint = to
          return [{ type: 'text', text: 'OK' }]
        }
        case 'mouse_move': {
          const p = pt(input.coordinate)!
          await this.helper.call('move', p)
          lastPoint = p
          return [{ type: 'text', text: 'OK' }]
        }
        case 'left_mouse_down':
        case 'left_mouse_up': {
          const r = await this.helper.call<{ x: number; y: number }>(member === 'left_mouse_down' ? 'mouse_down' : 'mouse_up', {})
          lastPoint = r
          return [{ type: 'text', text: 'OK' }]
        }
        case 'cursor_position': {
          const r = await this.helper.call<{ x: number; y: number }>('cursor', {})
          const [x, y] = toShotPoint(g, r)
          return [{ type: 'text', text: `X=${x},Y=${y}` }]
        }
        case 'scroll': {
          const p = pt(input.coordinate)
          const r = await this.helper.call<{ x: number; y: number }>('scroll', {
            x: p?.x, y: p?.y, direction: input.scroll_direction, amount: input.scroll_amount, modifiers: input.text ?? ''
          })
          lastPoint = r
          return [{ type: 'text', text: 'OK' }]
        }
        case 'type':
          await this.helper.call('type', { text: input.text }, 120000)
          return [{ type: 'text', text: 'OK' }]
        case 'key':
          await this.helper.call('key', { combo: input.text, repeat: input.repeat ?? 1 })
          return [{ type: 'text', text: 'OK' }]
        case 'hold_key':
          await this.helper.call('hold_key', { combo: input.text, duration: input.duration }, (Number(input.duration) + 5) * 1000)
          return [{ type: 'text', text: 'OK' }]
        case 'wait':
          await sleep(Number(input.duration) * 1000, signal)
          return [{ type: 'text', text: 'OK' }]
        default:
          throw new Error(`Unknown computer action: ${String(member)}`)
      }
    } finally {
      if (isMouse) this.hooks.agentMouseEnd(lastPoint)
    }
  }
}
