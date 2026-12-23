import { app, BrowserWindow, Menu, nativeImage, Notification, powerMonitor, Tray, type NativeImage } from 'electron'
import type { BackgroundSettings, ScheduledTask, TaskRun } from '@shared/types'
import type { Scheduler } from './scheduler'
import { describeSchedule, formatWhen } from './schedule'

export interface BackgroundDeps {
  scheduler: Scheduler
  settings: () => BackgroundSettings
  window: () => BrowserWindow | null
  /** Shows the main window (making it if needed) and resolves once its page has loaded. */
  showWindow: () => Promise<BrowserWindow>
  /** Asks the window to open a conversation, or the 定时任务 page when there is none. */
  openInWindow: (target: { conversationId?: string; page?: 'scheduler' }) => void
  /** Development aid: also write each notification here (the e2e test reads it). */
  notifyLog?: (n: { title: string; body: string; runId: string; conversationId?: string }) => void
}

/** Which finished runs get a notification, by the task's notify setting. */
export function shouldNotify(task: Pick<ScheduledTask, 'notify'>, run: Pick<TaskRun, 'status'>): boolean {
  if (task.notify === 'never') return false
  if (run.status === 'error' || run.status === 'missed') return true
  return task.notify === 'always' && run.status === 'ok'
}

export function notificationText(task: Pick<ScheduledTask, 'name'>, run: Pick<TaskRun, 'status' | 'summary' | 'late'>): { title: string; body: string } {
  const title =
    run.status === 'ok'
      ? `Wren · ${task.name}`
      : run.status === 'missed'
        ? `Wren · ${task.name} 错过了`
        : `Wren · ${task.name} 没做成`
  const body = (run.summary ?? '').replace(/\s+/g, ' ').trim() || (run.status === 'ok' ? '完成了。' : '点开看看。')
  return { title, body: `${run.late && run.status === 'ok' ? '（补跑）' : ''}${body}`.slice(0, 240) }
}

/** A 16pt ring with a hand: a clock, drawn in code so no image file is needed. Template on macOS. */
function trayIcon(): NativeImage {
  const size = 32
  const buf = Buffer.alloc(size * size * 4)
  const c = (size - 1) / 2
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c)
      const ring = d > 11.5 && d < 14.5
      const hand = (Math.abs(x - c) < 1.6 && y > 7 && y <= c + 1) || (Math.abs(y - c) < 1.6 && x >= c - 1 && x < 22)
      const i = (y * size + x) * 4
      if (ring || hand) {
        // BGRA; black, so macOS can tint it as a template image.
        buf[i] = 0
        buf[i + 1] = 0
        buf[i + 2] = 0
        buf[i + 3] = 255
      }
    }
  const img = nativeImage.createFromBitmap(buf, { width: size, height: size, scaleFactor: 2 })
  if (process.platform === 'darwin') img.setTemplateImage(true)
  return img
}

/**
 * Keeps Wren running for scheduled tasks: closing the window hides it, a tray (menu bar) icon
 * stays, finished runs show a system notification, and a click opens the run's conversation.
 */
export class Background {
  private tray: Tray | null = null
  private quitting = false
  /** Notifications are kept referenced until closed, or their click handler can be collected. */
  private live = new Set<Notification>()
  private hintShown = false

  constructor(private deps: BackgroundDeps) {}

  get isQuitting(): boolean {
    return this.quitting
  }

  start(): void {
    app.on('before-quit', () => (this.quitting = true))
    // After sleep the timer may be late; look for due tasks right away.
    powerMonitor.on('resume', () => this.deps.scheduler.check())
    powerMonitor.on('unlock-screen', () => this.deps.scheduler.check())
    this.deps.scheduler.on('finished', (task: ScheduledTask, run: TaskRun) => this.notify(task, run))
    this.deps.scheduler.on('changed', () => this.refreshTray())
    this.applySettings()
  }

  /** Call when the window is made: closing it hides it while background running is on. */
  attach(win: BrowserWindow): void {
    win.on('close', (e) => {
      if (this.quitting || !this.deps.settings().keepRunning) return
      e.preventDefault()
      win.hide()
      this.hideHint()
    })
  }

  applySettings(): void {
    const s = this.deps.settings()
    if (s.keepRunning) this.ensureTray()
    else this.destroyTray()
    if (process.platform === 'darwin' || process.platform === 'win32') {
      try {
        // Only touch the system's login items when they differ from the setting.
        if (app.getLoginItemSettings().openAtLogin !== s.openAtLogin)
          app.setLoginItemSettings(process.platform === 'win32' ? { openAtLogin: s.openAtLogin, args: ['--hidden'] } : { openAtLogin: s.openAtLogin })
      } catch (e) {
        console.warn('login item not set', e)
      }
    }
  }

  /** Started at login (or with --hidden): keep the window hidden. */
  static startedHidden(): boolean {
    if (process.argv.includes('--hidden')) return true
    if (process.platform === 'darwin') {
      try {
        return app.getLoginItemSettings().wasOpenedAtLogin
      } catch {
        return false
      }
    }
    return false
  }

  /** Brings the main window back (made again if it was closed). */
  showWindow(): Promise<BrowserWindow> {
    return this.deps.showWindow()
  }

  quit(): void {
    this.quitting = true
    app.quit()
  }

  private hideHint(): void {
    if (this.hintShown || process.platform === 'darwin') return
    this.hintShown = true
    const enabled = this.deps.scheduler.list().filter((t) => t.enabled).length
    if (!Notification.isSupported()) return
    const n = new Notification({
      title: 'Wren 还在后台运行',
      body: enabled ? `${enabled} 个定时任务会按时运行。要完全退出，在托盘图标的菜单里选“退出 Wren”。` : '要完全退出，在托盘图标的菜单里选“退出 Wren”。',
      silent: true
    })
    this.show(n)
  }

  private notify(task: ScheduledTask, run: TaskRun): void {
    if (!shouldNotify(task, run)) return
    const { title, body } = notificationText(task, run)
    this.deps.notifyLog?.({ title, body, runId: run.id, conversationId: run.conversationId })
    if (!Notification.isSupported()) return
    const n = new Notification({ title, body })
    n.on('click', () => {
      void this.deps.showWindow().then(() =>
        this.deps.openInWindow(run.conversationId ? { conversationId: run.conversationId } : { page: 'scheduler' })
      )
    })
    this.show(n)
  }

  private show(n: Notification): void {
    this.live.add(n)
    const drop = (): void => void this.live.delete(n)
    n.on('close', drop)
    n.on('click', drop)
    n.on('failed', drop)
    n.show()
    // Some platforms never send close; don't hold them forever.
    setTimeout(drop, 10 * 60_000).unref?.()
  }

  private ensureTray(): void {
    if (this.tray) return
    try {
      this.tray = new Tray(trayIcon())
    } catch (e) {
      console.warn('tray not available', e)
      return
    }
    this.tray.setToolTip('Wren')
    // macOS opens the menu on click; elsewhere a click brings the window back.
    if (process.platform !== 'darwin') this.tray.on('click', () => void this.deps.showWindow())
    this.refreshTray()
  }

  private destroyTray(): void {
    this.tray?.destroy()
    this.tray = null
  }

  private refreshTray(): void {
    if (!this.tray) return
    const now = Date.now()
    const tasks = this.deps.scheduler.list().filter((t) => t.enabled && t.nextRunAt !== null)
    tasks.sort((a, b) => (a.nextRunAt as number) - (b.nextRunAt as number))
    const running = this.deps.scheduler.runningTaskId()
    const runningTask = running ? this.deps.scheduler.get(running) : undefined
    const items: Electron.MenuItemConstructorOptions[] = [
      { label: '打开 Wren', click: () => void this.deps.showWindow() },
      {
        label: '定时任务…',
        click: () => void this.deps.showWindow().then(() => this.deps.openInWindow({ page: 'scheduler' }))
      },
      { type: 'separator' }
    ]
    if (runningTask) items.push({ label: `正在运行：${runningTask.name}`, enabled: false })
    if (tasks.length)
      for (const t of tasks.slice(0, 5))
        items.push({ label: `${t.name} · ${formatWhen(t.nextRunAt as number, now)}`, toolTip: describeSchedule(t.schedule, now), enabled: false })
    else if (!runningTask) items.push({ label: '没有排着的定时任务', enabled: false })
    items.push({ type: 'separator' }, { label: '退出 Wren', click: () => this.quit() })
    this.tray.setContextMenu(Menu.buildFromTemplate(items))
    this.tray.setToolTip(tasks.length ? `Wren · 下一个：${tasks[0].name} ${formatWhen(tasks[0].nextRunAt as number, now)}` : 'Wren')
  }
}
