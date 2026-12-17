// Runs line commands on the Mac through macctl. Background first: Accessibility or events posted
// to the target app's process, so the user's pointer stays where it is and they can keep working.
// When an app refuses background input, the same action falls back to the real pointer.

import { toScreenPoint } from '../computer/geometry'
import type { LineCommand } from './lineCommands'
import type { Frame } from './planner'
import { mightSend } from './instant'
import { canonicalApp } from './appNames'

export interface ExecutorDeps {
  helper: { call<T = unknown>(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<T> }
  /** Asks the user; resolves true to go ahead. */
  confirm: (title: string, detail: string) => Promise<boolean>
  /** 'background' (default): pointer stays put when the app allows it. 'drive': always the real pointer. */
  mode?: 'background' | 'drive'
  /** Shows where a click lands before it runs. */
  markAct?: (at: { x: number; y: number }, label: string) => Promise<void>
  sleep?: (ms: number) => Promise<void>
}

type Method = { method?: string }

export class LineExecutor {
  /** True once an action used the real pointer: from then on, the user's input means a takeover. */
  movedPointer = false
  /** The app the lines are aimed at: the one the user was in, then the last one opened. */
  currentApp: string | null

  constructor(private deps: ExecutorDeps & { target?: string | null }) {
    this.currentApp = deps.target ?? null
  }

  private get background(): boolean {
    return (this.deps.mode ?? 'background') === 'background'
  }

  /** Background call, else the real-pointer call. Returns how it was done. */
  private async either(bg: [string, Record<string, unknown>], fg: [string, Record<string, unknown>]): Promise<string> {
    if (this.background) {
      try {
        const r = await this.deps.helper.call<Method>(bg[0], bg[1])
        return `ok (background${r?.method ? `, ${r.method}` : ''})`
      } catch {
        // Fall through to the real pointer.
      }
    }
    this.movedPointer = true
    await this.deps.helper.call(fg[0], fg[1])
    return this.background ? 'ok (used the pointer: the app refused background input)' : 'ok'
  }

  private ref(refs: Map<number, string>, id: number): string {
    const r = refs.get(id)
    if (!r) throw new Error(`no element #${id}`)
    return r
  }

  async run(cmd: LineCommand, ctx: { frame: Frame; refs: Map<number, string> }): Promise<string> {
    const g = ctx.frame.geometry
    const at = (x: number, y: number): { x: number; y: number } => toScreenPoint(g, [x, y])
    switch (cmd.verb) {
      case 'click': {
        const p = at(cmd.x, cmd.y)
        await this.deps.markAct?.(p, cmd.count > 1 ? '双击' : cmd.button === 'right' ? '右键' : '点击')
        const args = { x: p.x, y: p.y, button: cmd.button, count: cmd.count }
        return this.either(['bg_click', args], ['click', args])
      }
      case 'drag': {
        // Dragging needs a real pointer path.
        this.movedPointer = true
        await this.deps.helper.call('drag', { from: at(cmd.x1, cmd.y1), to: at(cmd.x2, cmd.y2) })
        return 'ok'
      }
      case 'scroll': {
        const p = at(cmd.x, cmd.y)
        const args = { x: p.x, y: p.y, direction: cmd.direction, amount: cmd.amount }
        return this.either(['bg_scroll', args], ['scroll', args])
      }
      case 'type': {
        if (cmd.id !== undefined) await this.deps.helper.call('ax_action', { ref: this.ref(ctx.refs, cmd.id), action: 'focus', value: '' })
        return this.either(['bg_type', { text: cmd.text }], ['type', { text: cmd.text }])
      }
      case 'press': {
        if (mightSend(cmd.combo)) {
          const ok = await this.deps.confirm('按下回车？', `按 ${cmd.combo} 可能会把输入框里的内容发出去。确定要按吗？`)
          if (!ok) throw new Error('the user declined this key')
        }
        const args = { combo: cmd.combo, repeat: cmd.count }
        return this.either(['bg_key', args], ['key', args])
      }
      case 'press_el':
        await this.deps.helper.call('ax_action', { ref: this.ref(ctx.refs, cmd.id), action: 'press', value: '' })
        return 'ok'
      case 'focus_el':
        await this.deps.helper.call('ax_action', { ref: this.ref(ctx.refs, cmd.id), action: 'focus', value: '' })
        return 'ok'
      case 'wait':
        await (this.deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(cmd.ms)
        return 'ok'
      case 'open': {
        const app = canonicalApp(cmd.app)
        await this.deps.helper.call('open_app', { app })
        this.currentApp = app
        // Keys and text that follow go to the app just opened.
        await this.deps.helper.call('bg_target', { app }).catch(() => undefined)
        return 'ok'
      }
      case 'say':
      case 'done':
      case 'invalid':
        return 'ok'
    }
  }
}
