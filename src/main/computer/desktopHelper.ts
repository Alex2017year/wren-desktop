import type { EventEmitter } from 'node:events'

/**
 * What Wren needs from the native side to control the computer. Every platform speaks the same
 * command vocabulary as macctl (cursor, move, click, drag, scroll, type, key, hold_key, apps,
 * open_app, ax_tree, ax_action, bg_*, permissions) and reports Accessibility trees with the same
 * AX role names, so the computer tools, the voice planner and the line executor work unchanged.
 *
 *  - macOS: MacHelper talks to the Swift helper macctl (CGEvent + AXUIElement).
 *  - Linux (X11): LinuxHelper uses xdotool, xprop and AT-SPI (idea from opensky, see README).
 */

/** Unrequested events after `watchInput`: the user touched the mouse or keyboard, or asked to stop. */
export type HelperEvent =
  | { event: 'user_input'; kind: 'move' | 'click' | 'key' | 'scroll'; x?: number; y?: number }
  | { event: 'kill' }

export interface DesktopHelper extends EventEmitter<{ input: [HelperEvent] }> {
  /** True when this platform's helper can run here. */
  readonly available: boolean
  /** Why `available` is false, in the user's language (for errors and the settings page). */
  unavailableReason(): string
  call<T = unknown>(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<T>
  /** Starts the listen-only input watch. False when the platform refuses it. */
  watchInput(): Promise<boolean>
  stop(): void
}

export interface AXNode {
  ref: string
  depth: number
  role: string
  subrole?: string
  title?: string
  value?: string
  description?: string
  help?: string
  identifier?: string
  enabled?: boolean
  focused?: boolean
  selected?: boolean
  frame?: { x: number; y: number; width: number; height: number }
  actions?: string[]
}

export interface AXTree {
  app: { name: string; pid: number; bundleId: string }
  nodes: AXNode[]
  truncated: boolean
}

export interface RunningApp {
  name: string
  pid: number
  bundleId: string
  active: boolean
  hidden: boolean
}

/** The OS name as users say it, for dialogs and prompts. */
export function osLabel(platform: string = process.platform): string {
  return platform === 'darwin' ? 'Mac' : platform === 'linux' ? 'Linux 电脑' : '电脑'
}

/** The stop shortcut as shown to users. */
export function stopShortcutLabel(platform: string = process.platform): string {
  return platform === 'darwin' ? '⌘⇧⎋' : 'Ctrl+Shift+Esc'
}
