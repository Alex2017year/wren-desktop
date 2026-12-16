import { app } from 'electron'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { EventEmitter } from 'node:events'

/**
 * Client for `macctl`, the small Swift helper (native/macctl) that does what Node cannot:
 * synthesise mouse/keyboard events with CGEvent and read/drive the macOS Accessibility tree.
 * Protocol: one JSON object per line on stdin ({id, cmd, args}) and stdout ({id, ok, result|error}).
 *
 * macOS grants Accessibility and Screen Recording to the *responsible* app: Wren.app when
 * packaged, or the terminal/IDE you ran `npm run dev` from during development.
 */
/** Unrequested lines from macctl after `watch_input`: the user touched the mouse or keyboard, or pressed Esc twice. */
export type HelperEvent = { event: 'user_input'; kind: 'move' | 'click' | 'key' | 'scroll'; x?: number; y?: number } | { event: 'kill' }

export class MacHelper extends EventEmitter<{ input: [HelperEvent] }> {
  private proc: ChildProcessWithoutNullStreams | null = null
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()

  static locate(): string | null {
    const candidates = [
      process.env.WREN_MACCTL,
      join(process.resourcesPath ?? '', 'bin', 'macctl'),
      join(app.getAppPath(), 'resources', 'bin', 'macctl'),
      join(app.getAppPath(), 'native', 'macctl', '.build', 'macctl')
    ].filter((p): p is string => !!p)
    return candidates.find((p) => existsSync(p)) ?? null
  }

  get available(): boolean {
    return process.platform === 'darwin' && MacHelper.locate() !== null
  }

  private start(): ChildProcessWithoutNullStreams {
    if (this.proc && this.proc.exitCode === null) return this.proc
    if (process.platform !== 'darwin') throw new Error('Computer use needs macOS.')
    const bin = MacHelper.locate()
    if (!bin) throw new Error('macctl helper not found. Build it with `npm run helper:build` (see README).')
    const proc = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.proc = proc
    createInterface({ input: proc.stdout }).on('line', (line) => {
      let msg: { id: number; ok: boolean; result?: unknown; error?: string; event?: string }
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (typeof msg.event === 'string') {
        this.emit('input', msg as unknown as HelperEvent)
        return
      }
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.ok) p.resolve(msg.result)
      else p.reject(new Error(msg.error ?? 'macctl error'))
    })
    proc.stderr.on('data', (d) => console.warn('[macctl]', String(d).trim()))
    proc.on('exit', () => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer)
        p.reject(new Error('macctl exited'))
      }
      this.pending.clear()
      if (this.proc === proc) this.proc = null
    })
    return proc
  }

  call<T = unknown>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 15000): Promise<T> {
    const proc = this.start()
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`macctl ${cmd} timed out`))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      proc.stdin.write(JSON.stringify({ id, cmd, args }) + '\n')
    })
  }

  /** Starts macctl's listen-only input watch. False when macOS refuses it (no Input Monitoring). */
  async watchInput(): Promise<boolean> {
    try {
      const r = await this.call<{ watching: boolean }>('watch_input', {}, 5000)
      return !!r?.watching
    } catch {
      return false
    }
  }

  stop(): void {
    this.proc?.kill()
    this.proc = null
  }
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
