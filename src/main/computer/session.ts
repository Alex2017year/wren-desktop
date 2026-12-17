import { BrowserWindow, dialog, globalShortcut, screen } from 'electron'
import type { HudState } from '@shared/types'
import { takeoverDistance } from './voicePolicy'
import { osLabel, stopShortcutLabel } from './desktopHelper'

export const STOP_SHORTCUT = 'CommandOrControl+Shift+Escape'

/** Ignore pointer movement this long after an agent mouse action (events settle, momentum scroll). */
const SETTLE_MS = 350

export interface SessionCallbacks {
  createHud: () => BrowserWindow
  mainWindow: () => BrowserWindow | null
  hideMainWindow: () => boolean
  /** The user moved the mouse or pressed the stop shortcut. */
  onInterrupt: (reason: 'takeover' | 'stopped') => void
}

/**
 * One period of the agent controlling the Mac, within a single agent turn. It
 *  - asks the user once (or per action) before the first action,
 *  - shows a small always-on-top HUD with the current step and a Stop button,
 *  - registers a global stop shortcut,
 *  - watches the pointer: if the user moves the mouse, the agent stops and the user has control.
 */
export class ComputerSession {
  private hud: BrowserWindow | null = null
  private poll: NodeJS.Timeout | null = null
  private agentPoint: { x: number; y: number }
  private agentBusy = false
  private lastAgentAt = 0
  private minimized = false
  /** How far (points) the pointer may drift from where the agent left it before we call it a takeover. */
  private takeoverAt = takeoverDistance(false)
  active = false

  constructor(private cb: SessionCallbacks) {
    this.agentPoint = screen.getCursorScreenPoint()
  }

  async approve(summary: string): Promise<boolean> {
    const win = this.cb.mainWindow()
    const opts = {
      type: 'question' as const,
      buttons: ['允许', '不允许'],
      defaultId: 0,
      cancelId: 1,
      title: `Wren 想控制你的 ${osLabel()}`,
      message: `Wren 想用鼠标和键盘操作你的 ${osLabel()}`,
      detail:
        `${summary}\n\n操作期间右下角会显示状态条。移动鼠标、点“停止”或按 ${stopShortcutLabel()} 即可随时收回控制。`
    }
    const r = win && !win.isMinimized() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
    return r.response === 0
  }

  async confirmAction(summary: string): Promise<boolean> {
    const r = await dialog.showMessageBox({
      type: 'question',
      buttons: ['执行', '停止'],
      defaultId: 0,
      cancelId: 1,
      title: 'Wren',
      message: '允许这一步操作吗？',
      detail: summary
    })
    return r.response === 0
  }

  /** readOnly (guide mode): Wren only looks, so the pointer is not watched for a takeover. */
  start(readOnly = false, distance = takeoverDistance(false)): void {
    this.takeoverAt = distance
    if (this.active) {
      if (!readOnly && !this.poll) this.poll = setInterval(() => this.checkPointer(), 120)
      return
    }
    this.active = true
    this.agentPoint = screen.getCursorScreenPoint()
    this.lastAgentAt = Date.now()
    this.minimized = this.cb.hideMainWindow()
    this.hud = this.cb.createHud()
    globalShortcut.register(STOP_SHORTCUT, () => this.cb.onInterrupt('stopped'))
    if (!readOnly) this.poll = setInterval(() => this.checkPointer(), 120)
  }

  private checkPointer(): void {
    if (!this.active || this.agentBusy) return
    if (Date.now() - this.lastAgentAt < SETTLE_MS) return
    const p = screen.getCursorScreenPoint()
    const d = Math.hypot(p.x - this.agentPoint.x, p.y - this.agentPoint.y)
    if (d > this.takeoverAt) this.cb.onInterrupt('takeover')
  }

  agentMouseStart(): void {
    this.agentBusy = true
  }

  agentMouseEnd(point: { x: number; y: number } | null): void {
    this.agentBusy = false
    this.lastAgentAt = Date.now()
    // The helper reports where it left the pointer; fall back to where the pointer is now.
    this.agentPoint = point ?? screen.getCursorScreenPoint()
  }

  update(state: HudState): void {
    if (this.hud && !this.hud.isDestroyed()) this.hud.webContents.send('hud:state', state)
  }

  /** Hide the HUD for a screenshot so it is not in the picture. */
  hideForCapture(): void {
    if (this.hud && !this.hud.isDestroyed()) this.hud.setOpacity(0)
  }

  showAfterCapture(): void {
    if (this.hud && !this.hud.isDestroyed()) this.hud.setOpacity(1)
  }

  end(): void {
    if (!this.active) return
    this.active = false
    if (this.poll) clearInterval(this.poll)
    this.poll = null
    globalShortcut.unregister(STOP_SHORTCUT)
    if (this.hud && !this.hud.isDestroyed()) this.hud.close()
    this.hud = null
    const win = this.cb.mainWindow()
    if (this.minimized && win && !win.isDestroyed()) {
      win.restore()
      win.show()
    }
  }
}
