import { BrowserWindow, screen } from 'electron'
import type { CompanionMark } from '@shared/types'

/** How long a mark for an action shows before the action runs, so the user sees where it lands. */
export const ACT_LEAD_MS = 220

/**
 * A transparent, click-through window over the screen that shows where Wren is about to act
 * (drive mode) or what it is pointing at (guide mode). Idea from Freefall's on-screen companion.
 */
export class Companion {
  private win: BrowserWindow | null = null
  private marks: CompanionMark[] = []
  private ready: Promise<void> | null = null
  private actTimer: NodeJS.Timeout | null = null

  constructor(private create: (bounds: Electron.Rectangle) => BrowserWindow) {}

  private ensure(at: { x: number; y: number }): Promise<void> {
    const display = screen.getDisplayNearestPoint(at)
    if (this.win && !this.win.isDestroyed()) {
      const b = this.win.getBounds()
      const d = display.bounds
      if (b.x !== d.x || b.y !== d.y || b.width !== d.width || b.height !== d.height) this.win.setBounds(d)
      return this.ready ?? Promise.resolve()
    }
    const win = this.create(display.bounds)
    this.win = win
    this.ready = new Promise((resolve) => {
      win.webContents.once('did-finish-load', () => resolve())
      setTimeout(resolve, 1500)
    })
    win.on('closed', () => {
      if (this.win === win) {
        this.win = null
        this.ready = null
      }
    })
    return this.ready
  }

  private push(): void {
    const win = this.win
    if (!win || win.isDestroyed()) return
    const o = win.getBounds()
    win.webContents.send(
      'companion:marks',
      this.marks.map((m) => ({ ...m, x: m.x - o.x, y: m.y - o.y }))
    )
    if (this.marks.length) win.showInactive()
    else win.hide()
  }

  /** Guide mode: point at a spot with a label. Marks stay until cleared. */
  async point(at: { x: number; y: number }, label: string, keep = false): Promise<void> {
    await this.ensure(at)
    this.marks = [...(keep ? this.marks.filter((m) => m.kind === 'point') : []), { ...at, label, kind: 'point' as const }].slice(-6)
    this.push()
  }

  /** Drive mode: flash a ring where the next mouse action lands, then let it run. */
  async act(at: { x: number; y: number }, label: string): Promise<void> {
    await this.ensure(at)
    this.marks = [...this.marks.filter((m) => m.kind === 'point'), { ...at, label, kind: 'act' as const }]
    this.push()
    if (this.actTimer) clearTimeout(this.actTimer)
    this.actTimer = setTimeout(() => {
      this.marks = this.marks.filter((m) => m.kind !== 'act')
      this.push()
    }, 1200)
    await new Promise((r) => setTimeout(r, ACT_LEAD_MS))
  }

  clear(): void {
    this.marks = []
    this.push()
  }

  /** Keep marks out of screenshots. */
  hideForCapture(): void {
    if (this.win && !this.win.isDestroyed()) this.win.setOpacity(0)
  }

  showAfterCapture(): void {
    if (this.win && !this.win.isDestroyed()) this.win.setOpacity(1)
  }

  get hasMarks(): boolean {
    return this.marks.length > 0
  }
}
