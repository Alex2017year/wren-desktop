import type { BrowserWindow } from 'electron'
import type { Settings, ToolResultContent } from '@shared/types'
import { ToolDeclined } from '../tools/types'
import { ComputerDriver, type ComputerMember } from './driver'
import type { MacHelper } from './macHelper'
import type { ScreenCapturer } from './screen'
import { ComputerSession } from './session'
import { takeoverDistance, voiceApprovalStillValid, VOICE_APPROVAL_MS } from './voicePolicy'
import type { Companion } from './companion'

export type InterruptReason = 'takeover' | 'stopped'

/** What the agent runner needs from computer use; a fake stands in for it in tests. */
export interface ComputerPort {
  /** Start a turn. Nothing visible happens until the first `ensure`. */
  beginTurn(onInterrupt: (r: InterruptReason) => void): void
  /**
   * Ask for approval (per settings) and show the HUD. Throws ToolDeclined if the user says no.
   * readOnly (guide mode): only looks at the screen, so no approval and no takeover watch.
   * voice: a voice conversation; one approval covers follow-up voice commands for a few minutes,
   * and small pointer movements do not count as a takeover.
   */
  ensure(activity: string, opts?: { readOnly?: boolean; voice?: boolean }): Promise<void>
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
  /** Marks where clicks land before they run. */
  companion?: Companion
}

export class ComputerRuntime implements ComputerPort {
  private session: ComputerSession | null = null
  private approved = false
  private readOnly = false
  /** Until when a voice approval covers new voice turns. */
  private voiceApprovedUntil = 0
  private onInterrupt: (r: InterruptReason) => void = () => {}
  private driver: ComputerDriver

  constructor(private deps: RuntimeDeps) {
    this.driver = new ComputerDriver(deps.helper, deps.capturer, {
      agentMouseStart: () => this.session?.agentMouseStart(),
      agentMouseEnd: (p) => this.session?.agentMouseEnd(p),
      beforeAct: deps.companion ? (p, label) => deps.companion!.act(p, label) : undefined
    })
    deps.capturer.beforeCapture = () => {
      this.session?.hideForCapture()
      deps.companion?.hideForCapture()
    }
    deps.capturer.afterCapture = () => {
      this.session?.showAfterCapture()
      deps.companion?.showAfterCapture()
    }
  }

  beginTurn(onInterrupt: (r: InterruptReason) => void): void {
    this.onInterrupt = onInterrupt
    this.approved = false
  }

  async ensure(activity: string, opts: { readOnly?: boolean; voice?: boolean } = {}): Promise<void> {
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
    this.readOnly = !!opts.readOnly
    if (opts.readOnly) {
      this.session.start(true)
      this.setActivity(activity)
      return
    }
    const voice = !!opts.voice
    if (!this.approved && voiceApprovalStillValid({ voice, approvedUntil: this.voiceApprovedUntil, now: Date.now() })) this.approved = true
    if (!this.approved) {
      if (!(await this.session.approve(activity))) throw new ToolDeclined('The user did not allow computer control. Ask what they want instead.')
      this.approved = true
    } else if (s.computerApproval === 'every') {
      if (!(await this.session.confirmAction(activity))) throw new ToolDeclined('The user declined this action.')
    }
    // Each voice action extends the window, so a spoken back-and-forth is asked about once.
    if (voice) this.voiceApprovedUntil = Date.now() + VOICE_APPROVAL_MS
    this.session.start(false, takeoverDistance(voice))
    this.setActivity(activity)
  }

  run(member: ComputerMember, input: unknown, signal: AbortSignal): Promise<ToolResultContent[]> {
    return this.driver.run(member, input, signal)
  }

  setActivity(activity: string): void {
    this.session?.update({ activity, paused: false, guide: this.readOnly })
  }

  endTurn(): void {
    this.session?.end()
    this.session = null
    this.approved = false
  }
}
