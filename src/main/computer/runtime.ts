import type { BrowserWindow } from 'electron'
import type { Settings, ToolResultContent } from '@shared/types'
import { ToolDeclined } from '../tools/types'
import { ComputerDriver, type ComputerMember } from './driver'
import type { MacHelper } from './macHelper'
import type { ScreenCapturer } from './screen'
import { ComputerSession } from './session'

export type InterruptReason = 'takeover' | 'stopped'

/** What the agent runner needs from computer use; a fake stands in for it in tests. */
export interface ComputerPort {
  /** Start a turn. Nothing visible happens until the first `ensure`. */
  beginTurn(onInterrupt: (r: InterruptReason) => void): void
  /** Ask for approval (per settings) and show the HUD. Throws ToolDeclined if the user says no. */
  ensure(activity: string): Promise<void>
  run(member: ComputerMember, input: unknown, signal: AbortSignal): Promise<ToolResultContent[]>
  setActivity(activity: string): void
  endTurn(): void
}

export interface RuntimeDeps {
  helper: MacHelper
  capturer: ScreenCapturer
  settings: () => Settings
  mainWindow: () => BrowserWindow | null
  createHud: () => BrowserWindow
}

export class ComputerRuntime implements ComputerPort {
  private session: ComputerSession | null = null
  private approved = false
  private onInterrupt: (r: InterruptReason) => void = () => {}
  private driver: ComputerDriver

  constructor(private deps: RuntimeDeps) {
    this.driver = new ComputerDriver(deps.helper, deps.capturer, {
      agentMouseStart: () => this.session?.agentMouseStart(),
      agentMouseEnd: (p) => this.session?.agentMouseEnd(p)
    })
    deps.capturer.beforeCapture = () => this.session?.hideForCapture()
    deps.capturer.afterCapture = () => this.session?.showAfterCapture()
  }

  beginTurn(onInterrupt: (r: InterruptReason) => void): void {
    this.onInterrupt = onInterrupt
    this.approved = false
  }

  async ensure(activity: string): Promise<void> {
    if (process.platform !== 'darwin') throw new Error('Computer use needs macOS.')
    if (!this.deps.helper.available) throw new Error('The macctl helper is missing. Build it with `npm run helper:build`.')
    const s = this.deps.settings()
    if (!this.session) {
      this.session = new ComputerSession({
        createHud: this.deps.createHud,
        mainWindow: this.deps.mainWindow,
        hideMainWindow: () => {
          const w = this.deps.mainWindow()
          if (!s.hideWindowDuringComputerUse || !w || w.isDestroyed() || w.isMinimized()) return false
          w.minimize()
          return true
        },
        onInterrupt: (r) => this.onInterrupt(r)
      })
    }
    if (!this.approved) {
      if (!(await this.session.approve(activity))) throw new ToolDeclined('The user did not allow computer control. Ask what they want instead.')
      this.approved = true
    } else if (s.computerApproval === 'every') {
      if (!(await this.session.confirmAction(activity))) throw new ToolDeclined('The user declined this action.')
    }
    this.session.start()
    this.setActivity(activity)
  }

  run(member: ComputerMember, input: unknown, signal: AbortSignal): Promise<ToolResultContent[]> {
    return this.driver.run(member, input, signal)
  }

  setActivity(activity: string): void {
    this.session?.update({ activity, paused: false })
  }

  endTurn(): void {
    this.session?.end()
    this.session = null
    this.approved = false
  }
}
