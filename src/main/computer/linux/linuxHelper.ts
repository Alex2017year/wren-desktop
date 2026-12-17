import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, realpathSync, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { AXTree, DesktopHelper, HelperEvent, RunningApp } from '../desktopHelper'
import { parseChord, parseModifiers, xdotoolChord } from './keys'
import { classMatches, findEntry, parseDesktopEntry, parseWindowIds, parseWindowProps, type DesktopEntry, type WindowProps } from './x11'
import { ATSPI_SCRIPT } from './atspiScript'

/**
 * Linux (X11) backend for computer use, speaking macctl's command vocabulary:
 *  - mouse and keyboard with xdotool (XTest, so apps see real input),
 *  - windows and apps with xprop and .desktop files,
 *  - the accessibility tree over AT-SPI with a small python3 helper (see atspiScript.ts).
 * Approach follows opensky's Linux driver (MIT); the code is Wren's own.
 *
 * Coordinates in and out are Electron screen points, like on the Mac. X works in physical pixels,
 * so they are multiplied by the display scale on the way in and divided on the way out.
 */

export type Exec = (file: string, args: string[], opts?: { input?: string; timeoutMs?: number }) => Promise<string>

/** xdotool reads typed text in the current locale; under a C/POSIX locale it rejects any non-ASCII text. */
export function utf8Env(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cur = env.LC_ALL || env.LC_CTYPE || env.LANG || ''
  return /utf-?8/i.test(cur) ? env : { ...env, LC_ALL: 'C.UTF-8' }
}

const defaultExec: Exec = (file, args, opts = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(file, args, { encoding: 'utf8', env: utf8Env(process.env), timeout: opts.timeoutMs ?? 8000, maxBuffer: 8 * 1024 * 1024 }, (err, out, errOut) => {
      if (err) {
        const code = (err as NodeJS.ErrnoException).code
        reject(new Error(code === 'ENOENT' ? `没找到 ${file}，先安装它（见 README 的 Linux 一节）。` : `${file} ${args[0] ?? ''} failed: ${String(errOut || err.message).trim()}`))
        return
      }
      resolve(out)
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(opts.input ?? '')
  })

/**
 * Environment for apps Wren starts. Chromium sets NO_AT_BRIDGE=1 in its own environment, and a GTK
 * app that inherits it never joins the accessibility bus, so its ax_tree comes back empty. Drop it
 * and ask Chromium/Electron apps to build their accessibility tree.
 */
export function appEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, ACCESSIBILITY_ENABLED: '1' }
  delete out.NO_AT_BRIDGE
  return out
}

/** Full path of a command, following symlinks (google-chrome → /opt/google/chrome/...). */
function resolveBin(bin: string, env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync): string | null {
  const dirs = isAbsolute(bin) ? [''] : (env.PATH ?? '').split(delimiter).filter(Boolean)
  for (const d of dirs) {
    const p = d ? join(d, bin) : bin
    if (exists(p)) {
      try {
        return realpathSync(p)
      } catch {
        return p
      }
    }
  }
  return null
}

/**
 * Whether a command starts a Chromium-based app (Chrome, Edge, Brave, or an Electron app such as
 * Lark, Slack or VS Code): their install folder holds Chromium's resource packs. Such apps show an
 * empty window to AT-SPI unless started with --force-renderer-accessibility; switching it on at
 * runtime (org.a11y.Status) is not enough, as tested with Electron 45 on X11.
 */
export function isChromiumApp(bin: string, env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): boolean {
  const real = resolveBin(bin, env, exists)
  if (!real) return false
  const dir = dirname(real)
  return ['resources.pak', 'chrome_100_percent.pak', 'v8_context_snapshot.bin'].some((f) => exists(join(dir, f)))
}

export function onPath(bin: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.PATH ?? '').split(delimiter).some((d) => d && existsSync(join(d, bin)))
}

const SCROLL_BUTTON: Record<string, string> = { up: '4', down: '5', left: '6', right: '7' }
const MOUSE_BUTTON: Record<string, string> = { left: '1', middle: '2', right: '3' }

export interface LinuxHelperOptions {
  exec?: Exec
  env?: NodeJS.ProcessEnv
  /** Display scale factor (physical pixels per Electron point) of the primary display. */
  scale?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Where .desktop files are looked for. */
  appDirs?: string[]
  /** Pointer poll interval for the input watch. */
  pollMs?: number
}

export class LinuxHelper extends EventEmitter<{ input: [HelperEvent] }> implements DesktopHelper {
  private exec: Exec
  private env: NodeJS.ProcessEnv
  private scale: () => number
  private sleep: (ms: number) => Promise<void>
  private appDirs: string[]
  private pollMs: number
  private entries: DesktopEntry[] | null = null
  private atspi: ChildProcessWithoutNullStreams | null = null
  private atspiNext = 1
  private atspiPending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  private watch: NodeJS.Timeout | null = null
  /** Where the agent left the pointer (pixels) and until when its own movement settles. */
  private agentPx: { x: number; y: number } | null = null
  private agentBusy = 0
  private settleUntil = 0
  /** Window that keys and text go to (bg_target). */
  private targetWindow: string | null = null

  constructor(opts: LinuxHelperOptions = {}) {
    super()
    this.exec = opts.exec ?? defaultExec
    this.env = opts.env ?? process.env
    this.scale = opts.scale ?? (() => 1)
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    const home = this.env.HOME ?? homedir()
    this.appDirs = opts.appDirs ?? [
      join(home, '.local/share/applications'),
      '/usr/local/share/applications',
      '/usr/share/applications',
      '/var/lib/flatpak/exports/share/applications',
      join(home, '.local/share/flatpak/exports/share/applications'),
      '/var/lib/snapd/desktop/applications'
    ]
    this.pollMs = opts.pollMs ?? 120
  }

  get available(): boolean {
    return this.unavailableReason() === ''
  }

  unavailableReason(): string {
    if (process.platform !== 'linux') return '这台电脑不是 Linux。'
    if (!this.env.DISPLAY) {
      return this.env.WAYLAND_DISPLAY
        ? '电脑控制目前只支持 X11 会话。登录时选 “Ubuntu on Xorg” 之类的 X11 会话再试。'
        : '没有图形界面（DISPLAY 为空）。'
    }
    if (!onPath('xdotool', this.env)) return '没找到 xdotool，先安装：sudo apt install xdotool x11-utils'
    if (!onPath('xprop', this.env)) return '没找到 xprop，先安装：sudo apt install x11-utils'
    return ''
  }

  // ---------- coordinates ----------

  private toPx(p: { x: unknown; y: unknown }): { x: number; y: number } {
    const x = Number(p.x)
    const y = Number(p.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid coordinates')
    const s = this.scale() || 1
    return { x: Math.round(x * s), y: Math.round(y * s) }
  }

  private toPt(p: { x: number; y: number }): { x: number; y: number } {
    const s = this.scale() || 1
    return { x: p.x / s, y: p.y / s }
  }

  private xdo(args: string[], opts?: { input?: string; timeoutMs?: number }): Promise<string> {
    return this.exec('xdotool', args, opts)
  }

  /**
   * Moves the pointer and waits until X reports it there. (`xdotool mousemove --sync` waits for a
   * motion event and hangs forever when the pointer is already at the target.)
   */
  private async moveTo(p: { x: number; y: number }): Promise<void> {
    await this.xdo(['mousemove', String(p.x), String(p.y)])
    for (let i = 0; i < 10; i++) {
      const c = await this.cursorPx()
      if (Math.abs(c.x - p.x) <= 1 && Math.abs(c.y - p.y) <= 1) return
      await this.sleep(10)
    }
  }

  private async cursorPx(): Promise<{ x: number; y: number }> {
    const out = await this.xdo(['getmouselocation', '--shell'])
    const x = Number(/X=(-?\d+)/.exec(out)?.[1])
    const y = Number(/Y=(-?\d+)/.exec(out)?.[1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Cannot read the pointer position.')
    return { x, y }
  }

  private async withMods<T>(mods: string[], f: () => Promise<T>): Promise<T> {
    if (mods.length) await this.xdo(['keydown', ...mods])
    try {
      return await f()
    } finally {
      if (mods.length) await this.xdo(['keyup', ...[...mods].reverse()]).catch(() => undefined)
    }
  }

  /** Runs a pointer action and remembers where it left the pointer, so the watch can ignore it. */
  private async agentMouse<T>(f: () => Promise<T>): Promise<T> {
    this.agentBusy++
    try {
      return await f()
    } finally {
      this.agentBusy--
      this.settleUntil = Date.now() + 350
      this.agentPx = await this.cursorPx().catch(() => this.agentPx)
    }
  }

  // ---------- windows and apps ----------

  private async rootWindows(prop: '_NET_CLIENT_LIST' | '_NET_ACTIVE_WINDOW'): Promise<string[]> {
    return parseWindowIds(await this.exec('xprop', ['-root', prop]).catch(() => ''))
  }

  private async windowProps(id: string): Promise<WindowProps> {
    const out = await this.exec('xprop', ['-id', id, '_NET_WM_PID', 'WM_CLASS', '_NET_WM_NAME', 'WM_NAME', '_NET_WM_STATE', '_NET_WM_WINDOW_TYPE'])
    return parseWindowProps(out)
  }

  /** The active window and its properties, or null (desktop, nothing focused). */
  async activeWindow(): Promise<{ id: string; props: WindowProps } | null> {
    const [id] = await this.rootWindows('_NET_ACTIVE_WINDOW')
    if (!id) return null
    try {
      return { id, props: await this.windowProps(id) }
    } catch {
      return null
    }
  }

  private async desktopEntries(): Promise<DesktopEntry[]> {
    if (this.entries) return this.entries
    const out: DesktopEntry[] = []
    const seen = new Set<string>()
    for (const dir of this.appDirs) {
      let names: string[]
      try {
        names = await fs.readdir(dir)
      } catch {
        continue
      }
      for (const n of names) {
        if (!n.endsWith('.desktop')) continue
        const id = n.slice(0, -'.desktop'.length)
        if (seen.has(id)) continue
        seen.add(id)
        try {
          const e = parseDesktopEntry(id, await fs.readFile(join(dir, n), 'utf8'))
          if (e) out.push(e)
        } catch {
          /* unreadable entry */
        }
      }
    }
    this.entries = out
    return out
  }

  private async windows(): Promise<Array<{ id: string; props: WindowProps }>> {
    const ids = await this.rootWindows('_NET_CLIENT_LIST')
    const all = await Promise.all(
      ids.map(async (id) => {
        try {
          return { id, props: await this.windowProps(id) }
        } catch {
          return null
        }
      })
    )
    return all.filter((w): w is { id: string; props: WindowProps } => !!w && w.props.normal && !!w.props.wmClass)
  }

  async apps(): Promise<RunningApp[]> {
    const [wins, active, entries] = await Promise.all([this.windows(), this.rootWindows('_NET_ACTIVE_WINDOW'), this.desktopEntries()])
    const byClass = new Map<string, RunningApp>()
    for (const w of wins) {
      const cls = w.props.wmClass![1]
      const entry = entries.find((e) => classMatches(w.props.wmClass, e.wmClass ?? e.id, e))
      const name = entry?.name ?? cls
      const key = cls.toLowerCase()
      const prev = byClass.get(key)
      const isActive = active[0] === w.id
      if (prev) {
        prev.active ||= isActive
        prev.hidden &&= w.props.hidden
        continue
      }
      byClass.set(key, { name, pid: w.props.pid ?? 0, bundleId: entry?.id ?? w.props.wmClass![0], active: isActive, hidden: w.props.hidden })
    }
    return [...byClass.values()]
  }

  private async findWindow(query: string, entry?: DesktopEntry | null): Promise<{ id: string; props: WindowProps } | null> {
    const q = query.trim().toLowerCase()
    const wins = await this.windows()
    if (/^\d+$/.test(q)) return wins.find((w) => w.props.pid === Number(q)) ?? null
    return (
      wins.find((w) => classMatches(w.props.wmClass, query, entry)) ??
      wins.find((w) => w.props.title.toLowerCase().includes(q) && q.length > 2) ??
      null
    )
  }

  private async activate(id: string): Promise<void> {
    await this.xdo(['windowactivate', '--sync', id], { timeoutMs: 4000 }).catch(async () => {
      // Some window managers refuse _NET_ACTIVE_WINDOW from pagers; raise and focus directly.
      await this.xdo(['windowmap', id]).catch(() => undefined)
      await this.xdo(['windowraise', id]).catch(() => undefined)
      await this.xdo(['windowfocus', '--sync', id]).catch(() => undefined)
    })
  }

  async openApp(query: string): Promise<{ name: string; pid: number }> {
    const entries = await this.desktopEntries()
    const entry = findEntry(entries, query)
    const running = await this.findWindow(query, entry)
    if (running) {
      await this.activate(running.id)
      return { name: entry?.name ?? running.props.wmClass?.[1] ?? query, pid: running.props.pid ?? 0 }
    }
    let argv: string[] | null = entry ? entry.exec : null
    if (!argv && /^[\w.+-]+$/.test(query.trim()) && onPath(query.trim(), this.env)) argv = [query.trim()]
    if (!argv) throw new Error(`没找到应用：${query}。用 mac_list_apps 看正在运行的，或换个名字。`)
    if (isChromiumApp(argv[0], this.env) && !argv.includes('--force-renderer-accessibility')) {
      argv = [argv[0], '--force-renderer-accessibility', ...argv.slice(1)]
    }
    await new Promise<void>((resolve, reject) => {
      const child = spawn(argv![0], argv!.slice(1), { stdio: 'ignore', detached: true, env: appEnv(this.env) })
      child.once('error', () => reject(new Error(`打不开 ${argv![0]}，装了吗？`)))
      child.once('spawn', () => {
        child.unref()
        resolve()
      })
    })
    // Wait for its window (apps that hand off to a running instance never get our pid).
    for (let i = 0; i < 40; i++) {
      await this.sleep(200)
      const w = await this.findWindow(query, entry)
      if (w) {
        await this.activate(w.id)
        return { name: entry?.name ?? w.props.wmClass?.[1] ?? query, pid: w.props.pid ?? 0 }
      }
    }
    throw new Error(`启动了 ${entry?.name ?? query}，但 8 秒内没看到它的窗口。`)
  }

  // ---------- AT-SPI ----------

  private startAtspi(): ChildProcessWithoutNullStreams {
    if (this.atspi && this.atspi.exitCode === null) return this.atspi
    const py = this.env.WREN_PYTHON || 'python3'
    const proc = spawn(py, ['-c', ATSPI_SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'], env: this.env })
    this.atspi = proc
    createInterface({ input: proc.stdout }).on('line', (line) => {
      let msg: { id: number; ok: boolean; result?: unknown; error?: string }
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      const p = this.atspiPending.get(msg.id)
      if (!p) return
      this.atspiPending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.ok) p.resolve(msg.result)
      else p.reject(new Error(msg.error ?? 'AT-SPI error'))
    })
    let errText = ''
    proc.stderr.on('data', (d) => {
      errText = (errText + String(d)).slice(-2000)
    })
    const fail = (why: string): void => {
      for (const [, p] of this.atspiPending) {
        clearTimeout(p.timer)
        p.reject(new Error(why))
      }
      this.atspiPending.clear()
      if (this.atspi === proc) this.atspi = null
    }
    proc.on('error', () => fail(`没找到 ${py}，读不了界面结构。`))
    proc.on('exit', () =>
      fail(
        /Namespace Atspi|No module named 'gi'|ValueError/.test(errText)
          ? '读界面结构需要 python3-gi 和 gir1.2-atspi-2.0：sudo apt install python3-gi gir1.2-atspi-2.0'
          : `AT-SPI 助手退出了：${errText.trim().split('\n').pop() ?? ''}`
      )
    )
    return proc
  }

  private atspiCall<T>(cmd: string, args: Record<string, unknown>, timeoutMs: number): Promise<T> {
    const proc = this.startAtspi()
    const id = this.atspiNext++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.atspiPending.delete(id)
        reject(new Error(`AT-SPI ${cmd} timed out`))
        // A hung app can block the helper; start a fresh one next time.
        if (this.atspi === proc) {
          proc.kill()
          this.atspi = null
        }
      }, timeoutMs)
      this.atspiPending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      proc.stdin.write(JSON.stringify({ id, cmd, args }) + '\n')
    })
  }

  private async axTree(args: Record<string, unknown>, timeoutMs: number): Promise<AXTree> {
    let pid = 0
    let app = typeof args.app === 'string' ? args.app : ''
    if (!app) pid = (await this.activeWindow())?.props.pid ?? 0
    else {
      // AT-SPI names often differ from what the user says ("Lark" runs as "electron"): find the
      // app's window the way open_app does and read the tree by process id.
      const entry = findEntry(await this.desktopEntries(), app)
      const win = await this.findWindow(app, entry).catch(() => null)
      if (win?.props.pid) {
        pid = win.props.pid
        app = ''
      }
    }
    const tree = await this.atspiCall<AXTree>('ax_tree', { ...args, app, pid }, timeoutMs)
    // AT-SPI reports pixels; the rest of Wren works in points.
    const s = this.scale() || 1
    if (s !== 1) {
      for (const n of tree.nodes) {
        if (n.frame) n.frame = { x: n.frame.x / s, y: n.frame.y / s, width: n.frame.width / s, height: n.frame.height / s }
      }
    }
    return tree
  }

  /** Keys and text go to the bg_target app: bring it back if something else took focus. */
  private async focusTarget(): Promise<void> {
    if (!this.targetWindow) return
    const [active] = await this.rootWindows('_NET_ACTIVE_WINDOW')
    if (active === this.targetWindow) return
    const still = (await this.rootWindows('_NET_CLIENT_LIST')).includes(this.targetWindow)
    if (still) await this.activate(this.targetWindow)
    else this.targetWindow = null
  }

  // ---------- dispatch ----------

  async call<T = unknown>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 15000): Promise<T> {
    return (await this.dispatch(cmd, args, timeoutMs)) as T
  }

  private async dispatch(cmd: string, a: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const str = (k: string): string => (typeof a[k] === 'string' ? (a[k] as string) : '')
    const num = (k: string, d: number): number => (typeof a[k] === 'number' && Number.isFinite(a[k]) ? (a[k] as number) : d)
    switch (cmd) {
      case 'ping':
        return 'pong'
      case 'permissions': {
        const ok = this.available
        return { accessibility: ok, screenRecording: !!this.env.DISPLAY }
      }
      case 'cursor':
        return this.toPt(await this.cursorPx())
      case 'move': {
        const p = this.toPx(a as { x: unknown; y: unknown })
        await this.agentMouse(() => this.moveTo(p))
        return this.toPt(p)
      }
      case 'click': {
        const mods = parseModifiers(str('modifiers'))
        const button = MOUSE_BUTTON[str('button') || 'left']
        if (!button) throw new Error(`Unknown button ${str('button')}`)
        const count = Math.max(1, Math.min(3, Math.round(num('count', 1))))
        const hasPoint = typeof a.x === 'number' && typeof a.y === 'number'
        return this.agentMouse(async () => {
          if (hasPoint) {
            const p = this.toPx(a as { x: unknown; y: unknown })
            await this.moveTo(p)
          }
          await this.withMods(mods, () => this.xdo(['click', '--repeat', String(count), '--delay', '60', button]))
          return this.toPt(await this.cursorPx())
        })
      }
      case 'drag': {
        const from = this.toPx(a.from as { x: unknown; y: unknown })
        const to = this.toPx(a.to as { x: unknown; y: unknown })
        const mods = parseModifiers(str('modifiers'))
        await this.agentMouse(() =>
          this.withMods(mods, async () => {
            await this.moveTo(from)
            await this.xdo(['mousedown', '1'])
            try {
              // A few intermediate moves so drag-and-drop targets see motion.
              for (let i = 1; i <= 8; i++) {
                const x = Math.round(from.x + ((to.x - from.x) * i) / 8)
                const y = Math.round(from.y + ((to.y - from.y) * i) / 8)
                await this.moveTo({ x, y })
                await this.sleep(12)
              }
            } finally {
              await this.xdo(['mouseup', '1'])
            }
          })
        )
        return this.toPt(to)
      }
      case 'mouse_down':
      case 'mouse_up':
        await this.agentMouse(() => this.xdo([cmd === 'mouse_down' ? 'mousedown' : 'mouseup', '1']))
        return this.toPt(await this.cursorPx())
      case 'scroll': {
        const dir = str('direction') || 'down'
        const button = SCROLL_BUTTON[dir]
        if (!button) throw new Error(`Unknown scroll direction ${dir}`)
        const amount = Math.max(1, Math.min(100, Math.round(num('amount', 3))))
        const mods = parseModifiers(str('modifiers'))
        const hasPoint = typeof a.x === 'number' && typeof a.y === 'number'
        return this.agentMouse(async () => {
          if (hasPoint) {
            const p = this.toPx(a as { x: unknown; y: unknown })
            await this.moveTo(p)
          }
          await this.withMods(mods, () => this.xdo(['click', '--repeat', String(amount), '--delay', '15', button]))
          return this.toPt(await this.cursorPx())
        })
      }
      case 'type': {
        const text = str('text')
        if (!text) return 'OK'
        await this.focusTarget()
        // --file - keeps the text off the command line. xdotool sends "\n" as Linefeed, which GTK
        // and Chromium ignore, so each line break is pressed as Return.
        const lines = text.replace(/\r\n?/g, '\n').split('\n')
        for (let i = 0; i < lines.length; i++) {
          if (i > 0) await this.xdo(['key', '--clearmodifiers', 'Return'])
          if (lines[i]) await this.xdo(['type', '--clearmodifiers', '--delay', '6', '--file', '-'], { input: lines[i], timeoutMs: Math.max(timeoutMs, 10000) })
        }
        return 'OK'
      }
      case 'key': {
        const chord = xdotoolChord(parseChord(str('combo')))
        const repeat = Math.max(1, Math.min(100, Math.round(num('repeat', 1))))
        await this.focusTarget()
        await this.xdo(['key', '--clearmodifiers', '--repeat', String(repeat), '--delay', '30', chord])
        return 'OK'
      }
      case 'hold_key': {
        const c = parseChord(str('combo'))
        const keys = [...c.mods, ...(c.key ? [c.key] : [])]
        await this.xdo(['keydown', ...keys])
        try {
          await this.sleep(Math.min(300, num('duration', 1)) * 1000)
        } finally {
          await this.xdo(['keyup', ...keys.reverse()])
        }
        return 'OK'
      }
      // X has no reliable way to give an unfocused window input (XSendEvent is ignored by most
      // toolkits), so background variants decline and the line executor uses the real input.
      case 'bg_click':
      case 'bg_type':
      case 'bg_key':
      case 'bg_scroll':
        throw new Error('Background input is not available on Linux.')
      case 'bg_target': {
        const q = str('app')
        this.targetWindow = q ? ((await this.findWindow(q))?.id ?? null) : null
        return { pid: null }
      }
      case 'watch_input':
        return { watching: await this.watchInput() }
      case 'apps':
        return this.apps()
      case 'open_app': {
        const q = str('app')
        if (!q) throw new Error('open_app needs app')
        return this.openApp(q)
      }
      case 'front': {
        const w = await this.activeWindow()
        return w ? { id: w.id, pid: w.props.pid, title: w.props.title, app: w.props.wmClass?.[1] ?? '' } : null
      }
      case 'ax_tree':
        return this.axTree(
          { app: str('app'), maxDepth: num('maxDepth', 25), maxNodes: num('maxNodes', 600), windowOnly: a.windowOnly !== false },
          timeoutMs
        )
      case 'ax_action': {
        const action = str('action')
        const r = await this.atspiCall<{ message?: string }>('ax_action', { ref: str('ref'), action, value: str('value') }, timeoutMs)
        return r
      }
      default:
        throw new Error(`Unknown command ${cmd}`)
    }
  }

  /**
   * Polls the pointer. Moving it away from where Wren left it counts as the user taking over.
   * X has no listen-only input hook without extra permissions, so keys are not watched; the
   * stop shortcut (Ctrl+Shift+Esc) is registered by the caller instead.
   */
  async watchInput(): Promise<boolean> {
    if (this.watch) return true
    if (!this.available) return false
    this.agentPx = await this.cursorPx().catch(() => null)
    this.watch = setInterval(() => void this.pollPointer(), this.pollMs)
    this.watch.unref?.()
    return true
  }

  private async pollPointer(): Promise<void> {
    if (this.agentBusy > 0 || Date.now() < this.settleUntil) return
    const p = await this.cursorPx().catch(() => null)
    if (!p || this.agentBusy > 0 || Date.now() < this.settleUntil) return
    if (!this.agentPx) {
      this.agentPx = p
      return
    }
    if (Math.hypot(p.x - this.agentPx.x, p.y - this.agentPx.y) > 6 * (this.scale() || 1)) {
      this.agentPx = p
      const pt = this.toPt(p)
      this.emit('input', { event: 'user_input', kind: 'move', x: pt.x, y: pt.y })
    }
  }

  stop(): void {
    if (this.watch) clearInterval(this.watch)
    this.watch = null
    this.atspi?.kill()
    this.atspi = null
  }
}
