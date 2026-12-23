import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, screen, shell, globalShortcut, session, systemPreferences } from 'electron'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import type {
  Attachment,
  BrowserCommand,
  BrowserTabInfo,
  ConfirmAnswer,
  ConfirmRequest,
  Conversation,
  ConvMode,
  GroundedInsertOptions,
  GroundedRequest,
  DeckEdit,
  DeckRequest,
  ImExtensionInput,
  ImSnapshot,
  ImSuggestions,
  MemoryKind,
  Part,
  PermissionStatus,
  PluginInput,
  SettingsUpdate,
  SchedulerView,
  SopLibraryInfo,
  TaskInput,
  ToolPolicy,
  VoiceSettings,
  VoiceState
} from '@shared/types'
import { Store } from './store'
import { BrowserController } from './browser/controller'
import { MacHelper } from './computer/macHelper'
import { LinuxHelper } from './computer/linux/linuxHelper'
import type { AXTree, DesktopHelper, HelperEvent, RunningApp } from './computer/desktopHelper'
import { STOP_SHORTCUT } from './computer/session'
import { ScreenCapturer } from './computer/screen'
import { ComputerRuntime } from './computer/runtime'
import { AgentRunner } from './agent/runner'
import { AnthropicProvider } from './agent/providers/anthropic'
import { OpenAIProvider } from './agent/providers/openai'
import { deepseekAcceptsImages, deepseekEffortFor } from './agent/models'
import { effectiveEngine } from './voice/stt'
import type { Provider } from './agent/providers/types'
import { buildTools, BUILTIN_BROWSER, BUILTIN_IM } from './tools/registry'
import { systemPrompt } from './agent/systemPrompt'
import { BrowserHistory } from './browser/history'
import { PluginManager } from './plugins/manager'
import { ImHub } from './im/hub'
import { suggestReplies } from './im/suggest'
import { Companion } from './computer/companion'
import { VoiceController } from './voice/controller'
import { runPlanner } from './voice/planner'
import { LineExecutor } from './voice/lineExecutor'
import { KnowledgeBase } from './knowledge/base'
import { GroundedMetrics } from './grounded/metrics'
import { GroundedService, InsertBlocked } from './grounded/service'
import { DeckService } from './deck/service'
import { WorkLog, deckSnapshot, draftSnapshot, type WorkEvent } from './sop/worklog'
import { SopLibrary } from './sop/library'
import { SopService, type SopDraftEdit } from './sop/service'
import { readJSON, writeJSON } from './util/files'
import { MemoryStore } from './memory/store'
import { memoryTools } from './memory/tools'
import { memoryPrompt, SENSITIVE_ZH, sensitiveKind } from './memory/format'
import { Scheduler, type SchedulerData } from './scheduler/scheduler'
import { executeTask } from './scheduler/execute'
import { schedulerTools } from './scheduler/tools'
import { Background } from './scheduler/background'
import type { ComputerPort } from './computer/runtime'
import type { RunnerDeps } from './agent/runner'

// Chat web apps (WhatsApp Web above all) turn away browsers that don't look like Chrome.
app.userAgentFallback = app.userAgentFallback
  .replace(/\sElectron\/\S+/, '')
  .replace(new RegExp(`\\s${app.getName()}\\/\\S+`, 'i'), '')
  .replace(/\swren-desktop\/\S+/i, '')

const store = new Store()
const browser = new BrowserController()
const userData = app.getPath('userData')
const history = new BrowserHistory(join(userData, 'browser-history.json'))
const plugins = new PluginManager(join(userData, 'plugins.json'))
const im = new ImHub(join(userData, 'im-extensions.json'))
const knowledge = new KnowledgeBase(join(userData, 'knowledge.json'))
const groundedMetrics = new GroundedMetrics(join(userData, 'grounded-metrics.json'))
// macOS drives the computer through the Swift helper macctl; Linux (X11) through xdotool and AT-SPI.
const helper: DesktopHelper =
  process.platform === 'linux'
    ? new LinuxHelper({ scale: () => screen.getPrimaryDisplay().scaleFactor })
    : new MacHelper()
const capturer = new ScreenCapturer(() => store.getSettings().screenshotMaxEdge)
let mainWindow: BrowserWindow | null = null

function rendererUrl(hash = ''): { url?: string; file?: string; hash: string } {
  const dev = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && dev) return { url: hash ? `${dev}#${hash}` : dev, hash }
  return { file: join(__dirname, '../renderer/index.html'), hash }
}

function load(win: BrowserWindow, hash = ''): void {
  const r = rendererUrl(hash)
  if (r.url) void win.loadURL(r.url)
  else void win.loadFile(r.file!, hash ? { hash } : undefined)
}

function createHud(): BrowserWindow {
  const area = screen.getPrimaryDisplay().workArea
  const w = 340
  const h = 64
  const hud = new BrowserWindow({
    width: w,
    height: h,
    x: area.x + area.width - w - 16,
    y: area.y + area.height - h - 16,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    show: false,
    type: process.platform === 'darwin' ? 'panel' : undefined,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: false }
  })
  hud.setAlwaysOnTop(true, 'screen-saver')
  hud.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  // Keep the HUD out of screenshots where the OS honours it; we also hide it during captures.
  hud.setContentProtection(true)
  load(hud, 'hud')
  hud.once('ready-to-show', () => hud.showInactive())
  return hud
}

/** Transparent, click-through window that marks where Wren acts or points. */
function createCompanionWindow(bounds: Electron.Rectangle): BrowserWindow {
  const win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    enableLargerThanScreen: true,
    type: process.platform === 'darwin' ? 'panel' : undefined,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: false }
  })
  win.setIgnoreMouseEvents(true)
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.setContentProtection(true)
  load(win, 'companion')
  return win
}
const companion = new Companion(createCompanionWindow)

const computer = new ComputerRuntime({
  helper,
  capturer,
  settings: () => store.getSettings(),
  mainWindow: () => mainWindow,
  createHud,
  companion
})

function makeProvider(conv?: Conversation): Provider {
  const s = store.getSettings()
  if (s.provider === 'openai')
    return new OpenAIProvider({ apiKey: store.getApiKey('openai') ?? null, baseURL: s.openai.baseURL, model: s.openai.model })
  if (s.provider === 'deepseek')
    return new OpenAIProvider({
      kind: 'deepseek',
      apiKey: store.getApiKey('deepseek') ?? process.env.DEEPSEEK_API_KEY ?? null,
      baseURL: s.deepseek.baseURL || 'https://api.deepseek.com',
      model: s.deepseek.model,
      extraBody: { reasoning_effort: deepseekEffortFor(s.deepseek.effort, !!conv?.voice) },
      history: { reasoningContent: s.deepseek.effort !== 'none', images: deepseekAcceptsImages(s.deepseek.model) }
    })
  return new AnthropicProvider({
    apiKey: store.getApiKey('anthropic') ?? null,
    baseURL: s.anthropic.baseURL,
    model: s.anthropic.model,
    effort: s.anthropic.effort
  })
}

function send(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args)
}

/** Asks the user in a native dialog. "Always" lasts for this conversation. */
async function confirmDialog(req: ConfirmRequest): Promise<ConfirmAnswer> {
  const buttons = req.allowAlways ? ['允许一次', '本对话都允许', '拒绝'] : ['允许', '拒绝']
  const opts = {
    type: 'question' as const,
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    title: req.title,
    message: req.title,
    detail: [req.action, req.details].filter(Boolean).join('\n\n'),
    noLink: true
  }
  const r = mainWindow ? await dialog.showMessageBox(mainWindow, opts) : await dialog.showMessageBox(opts)
  if (r.response === buttons.length - 1) return 'deny'
  return req.allowAlways && r.response === 1 ? 'always' : 'once'
}

// ---- 长期记忆: your rules + notes Wren keeps, two Markdown files, read into every conversation. ----
const memory = new MemoryStore(() => join(userData, 'memory'))
const memoryOn = (): boolean => store.getSettings().memory.enabled
const memoryToolList = memoryTools(memory, () => store.getSettings().memory)
memory.on('changed', (v) => send('memory:changed', v))

// ---- 定时任务: tasks Wren runs by itself at set times, also with the window closed. ----
const scheduler = new Scheduler({
  load: () => readJSON<SchedulerData>(join(userData, 'scheduler.json')),
  save: (d) => writeJSON(join(userData, 'scheduler.json'), d),
  // runner and bgRunner are made below; this only runs once a task is due.
  execute: (task, run, signal) => executeTask(task, run, signal, { store, runner: bgRunner, busyElsewhere: (id) => runner.isRunning(id) })
})
const schedulerToolList = schedulerTools(scheduler)

const runnerDeps: RunnerDeps = {
  store,
  provider: (_settings, conv) => makeProvider(conv),
  tools: (conv) =>
    buildTools(
      { browser, helper, capturer, plugins, im, companion, memory: { tools: memoryToolList, enabled: memoryOn }, scheduler: schedulerToolList },
      conv
    ),
  system: async (conv) => {
    const off = conv.disabledPlugins ?? []
    const on = memoryOn()
    const mem = on ? memoryPrompt(await memory.read().catch(() => ({ rules: '', items: [] }))) : ''
    return systemPrompt({
      memory: mem,
      memoryWrite: on && conv.mode !== 'chat',
      computerUse: conv.computerUse && conv.mode !== 'chat',
      platform: process.platform,
      mode: conv.mode ?? 'work',
      browser: !off.includes(BUILTIN_BROWSER),
      browserFillOnly: store.getSettings().browserFillOnly,
      im: !off.includes(BUILTIN_IM),
      guide: !!conv.guide,
      voice: !!conv.voice,
      plugins: plugins.activeSummaries(off).map((p) => `${p.name} (${p.prefix}*)${p.description ? `: ${p.description}` : ''}`)
    })
  },
  confirm: confirmDialog,
  computer,
  emit: (e) => send('agent:event', e)
}
const runner = new AgentRunner(runnerDeps)

/**
 * Scheduled runs use their own runner. It never drives the computer, so a run that starts while
 * you use computer use in a conversation can't end or take over your session; and it never asks
 * (nobody may be there to answer), so every approval is declined.
 */
const noComputer: ComputerPort = {
  beginTurn: () => {},
  ensure: async () => {
    throw new Error('定时任务运行时不能操控电脑。')
  },
  run: async () => {
    throw new Error('定时任务运行时不能操控电脑。')
  },
  setActivity: () => {},
  endTurn: () => {}
}
const bgRunner = new AgentRunner({ ...runnerDeps, computer: noComputer, confirm: async () => 'deny', autoScreenshot: false })

function schedulerView(): SchedulerView {
  return {
    tasks: scheduler.list(),
    runs: scheduler.recentRuns(50),
    runningTaskId: scheduler.runningTaskId(),
    notificationsSupported: Notification.isSupported(),
    platform: process.platform
  }
}
scheduler.on('changed', () => send('scheduler:changed', schedulerView()))
// A run's conversation is made in the main process; tell the window to show it in the list.
scheduler.on('finished', () => send('scheduler:changed', schedulerView()))

const background = new Background({
  scheduler,
  settings: () => store.getSettings().background,
  window: () => mainWindow,
  showWindow: async () => {
    if (!mainWindow || mainWindow.isDestroyed()) createMainWindow()
    const win = mainWindow!
    if (win.webContents.isLoading()) await new Promise<void>((r) => win.webContents.once('did-finish-load', () => r()))
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    return win
  },
  openInWindow: (target) => send('scheduler:open', target),
  notifyLog: process.env['WREN_NOTIFY_LOG']
    ? (n) => void appendFile(process.env['WREN_NOTIFY_LOG']!, JSON.stringify(n) + '\n').catch(() => {})
    : undefined
})

// ---- Right panel: main asks the renderer to open, switch or close tabs. ----
const pendingCommands = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
browser.command = (cmd) =>
  new Promise((resolve, reject) => {
    if (!mainWindow || mainWindow.isDestroyed()) return reject(new Error('The app window is closed.'))
    const reqId = randomUUID()
    const timer = setTimeout(() => {
      pendingCommands.delete(reqId)
      reject(new Error('The browser panel did not answer.'))
    }, 10000)
    pendingCommands.set(reqId, { resolve, reject, timer })
    send('browser:command', { ...cmd, reqId } as BrowserCommand)
  })
browser.onVisit = (v) => history.visit(v)
browser.fillOnly = () => store.getSettings().browserFillOnly

// ---- IM: live chat, focus requests, auto-suggest. ----
im.on('snapshot', (s: ImSnapshot) => {
  send('im:snapshot', s)
  grounded.observe(s)
})
im.on('extensions', () => send('im:extensions', im.extensions()))
im.on('tab', () => send('im:states', im.states()))
im.on('focus-tab', (tabId: string) => send('im:focusTab', tabId))
const suggestRuns = new Map<string, AbortController>()
async function runSuggest(snap: ImSnapshot): Promise<void> {
  const last = snap.messages.at(-1)
  const forText = last?.text ?? ''
  suggestRuns.get(snap.tabId)?.abort()
  const ctrl = new AbortController()
  suggestRuns.set(snap.tabId, ctrl)
  send('im:suggestions', { tabId: snap.tabId, forText, suggestions: [], pending: true } satisfies ImSuggestions)
  try {
    const suggestions = await suggestReplies(makeProvider(), snap, store.getSettings().imReplyStyle ?? '', ctrl.signal)
    if (!ctrl.signal.aborted) send('im:suggestions', { tabId: snap.tabId, forText, suggestions } satisfies ImSuggestions)
  } catch (err) {
    if (!ctrl.signal.aborted)
      send('im:suggestions', { tabId: snap.tabId, forText, suggestions: [], error: errMsg(err) } satisfies ImSuggestions)
  } finally {
    if (suggestRuns.get(snap.tabId) === ctrl) suggestRuns.delete(snap.tabId)
  }
}
im.on('incoming', (snap: ImSnapshot) => void runSuggest(snap))

// ---- 有据回复: chat + approved folders -> cited draft -> rule check -> target check -> insert. ----
const grounded = new GroundedService({
  im,
  knowledge,
  provider: () => makeProvider(),
  metrics: groundedMetrics,
  style: () => store.getSettings().imReplyStyle ?? ''
})
knowledge.on('changed', (l) => send('knowledge:changed', l))
const groundedRuns = new Map<string, AbortController>()

// ---- 更新 PPT 指标页: deck + data -> new numbers with sources -> checks -> a new .pptx. Never overwrites. ----
const deck = new DeckService({
  fs: {
    read: (p) => readFile(p),
    write: (p, d) => writeFile(p, d),
    exists: (p) => stat(p).then(
      () => true,
      () => false
    )
  },
  provider: () => makeProvider(),
  recipes: () => sopLibrary.recipes()
})
/** Only files the user picked in a dialog, or that Wren wrote, can be read or opened. */
const deckPicked = new Set<string>()
const deckWritten = new Set<string>()
let deckRun: AbortController | null = null

// ---- 总结成 SOP: one conversation's record -> a SOP that cites it -> saved as Markdown on confirm. ----
const worklog = new WorkLog({
  read: () => readJSON<Record<string, WorkEvent[]>>(join(userData, 'sop-worklog.json')),
  write: (d) => writeJSON(join(userData, 'sop-worklog.json'), d)
})
const sopConfigFile = join(userData, 'sop.json')
let sopDir = join(app.getPath('documents'), 'Wren', 'SOP')
const sopLibrary = new SopLibrary(() => sopDir)
const sop = new SopService({
  provider: () => makeProvider(),
  worklog,
  library: sopLibrary,
  conversations: { get: (id) => store.getConversation(id), list: () => store.listConversations() }
})
/** The conversation open in the main window; PPT updates and drafts made now count as its work. */
let activeConvId: string | null = null
let sopRun: AbortController | null = null

plugins.on('changed', () => send('plugins:changed', plugins.list()))

function isMemoryKind(k: unknown): k is MemoryKind {
  return k === 'preference' || k === 'profile' || k === 'project' || k === 'other'
}

function errMsg(err: unknown): string {
  return String((err as Error)?.message ?? err)
}

// ---- Voice control: a global shortcut opens a small bar that listens (idea from Freefall). ----
let voiceBar: BrowserWindow | null = null
const VOICE_W = 560
const VOICE_H = 168
function pushVoice(state: VoiceState): void {
  if (voiceBar && !voiceBar.isDestroyed()) voiceBar.webContents.send('voice:state', state)
}
function createVoiceBar(): BrowserWindow {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const win = new BrowserWindow({
    width: VOICE_W,
    height: VOICE_H,
    x: Math.round(area.x + (area.width - VOICE_W) / 2),
    y: Math.round(area.y + area.height - VOICE_H - 72),
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    show: false,
    type: process.platform === 'darwin' ? 'panel' : undefined,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: false }
  })
  win.setAlwaysOnTop(true, 'floating')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.setContentProtection(true)
  win.on('closed', () => {
    if (voiceBar === win) voiceBar = null
  })
  load(win, 'voice')
  return win
}

const voice = new VoiceController({
  settings: () => store.getSettings(),
  // DeepSeek speech-to-text falls back to the DeepSeek model key, so one key covers both.
  apiKey: () =>
    store.getVoiceKey() ??
    (effectiveEngine(store.getSettings().voice) === 'deepseek' ? (store.getApiKey('deepseek') ?? process.env.DEEPSEEK_API_KEY) : undefined),
  helper,
  runner,
  store,
  markAct: (at, label) => companion.act(at, label),
  clearMarks: () => companion.clear(),
  confirm: async (title, detail) => {
    const opts = { type: 'question' as const, buttons: ['按下', '不按'], defaultId: 1, cancelId: 1, title, message: title, detail, noLink: true }
    const r = voiceBar && !voiceBar.isDestroyed() ? await dialog.showMessageBox(voiceBar, opts) : await dialog.showMessageBox(opts)
    return r.response === 0
  },
  conversationChanged: (id) => send('voice:conversation', id),
  pushState: pushVoice,
  approve: async (title, detail) => {
    const opts = { type: 'question' as const, buttons: ['允许', '不允许'], defaultId: 0, cancelId: 1, title, message: title, detail, noLink: true }
    const r = voiceBar && !voiceBar.isDestroyed() ? await dialog.showMessageBox(voiceBar, opts) : await dialog.showMessageBox(opts)
    return r.response === 0
  },
  // Drive mode: stream one command per line and run each as it is written (see voice/planner.ts).
  plan: async (text, o) => {
    if (!helper.available) throw new Error(helper.unavailableReason())
    // The voice bar took focus; put the app the user was in back in front, and aim keys at it.
    if (o.target) await helper.call('open_app', { app: o.target }).catch(() => undefined)
    await helper.call('bg_target', { app: o.target ?? '' }).catch(() => undefined)
    const executor = new LineExecutor({
      helper,
      target: o.target,
      confirm: (title, detail) => voiceConfirm(title, detail),
      markAct: (at, label) => companion.act(at, label)
    })
    // Esc twice always stops. Other input only counts as a takeover once Wren has used the real
    // pointer; while it works in the background the user can keep using their Mac.
    await helper.watchInput()
    const onInput = (e: HelperEvent): void => {
      if (e.event === 'kill') o.stop('kill')
      else if (executor.movedPointer) o.stop('takeover')
    }
    helper.on('input', onInput)
    // Linux has no listen-only key hook, so Esc twice cannot be seen; the stop shortcut works instead.
    const stopKey = process.platform !== 'darwin' && !globalShortcut.isRegistered(STOP_SHORTCUT)
    if (stopKey) globalShortcut.register(STOP_SHORTCUT, () => o.stop('kill'))
    try {
      return await runPlanner(text, {
        provider: () => makeProvider({ voice: true } as Conversation),
        capture: () => capturer.screenshot(),
        // The element table follows the app in front: after `open "X"` it must list X, not the app
        // the user started in (stale #N numbers otherwise point into the wrong app).
        axTree: () => helper.call<AXTree>('ax_tree', { app: executor.currentApp ?? '', maxDepth: 18, maxNodes: 400, windowOnly: true }, 8000),
        frameKey: () => frontKey(),
        platform: process.platform,
        exec: (cmd, ctx) => executor.run(cmd, ctx),
        say: o.say,
        onTurn: o.onTurn,
        signal: o.signal,
        settleMs: 250,
        maxTurns: Math.min(20, store.getSettings().maxSteps)
      })
    } finally {
      helper.off('input', onInput)
      if (stopKey) globalShortcut.unregister(STOP_SHORTCUT)
      companion.clear()
    }
  }
})

/** Confirmation for a key that could send something (Return in a chat box). */
async function voiceConfirm(title: string, detail: string): Promise<boolean> {
  const opts = { type: 'question' as const, buttons: ['按下', '不按'], defaultId: 1, cancelId: 1, title, message: title, detail, noLink: true }
  const r = voiceBar && !voiceBar.isDestroyed() ? await dialog.showMessageBox(voiceBar, opts) : await dialog.showMessageBox(opts)
  return r.response === 0
}

/**
 * Identity of the window in front, for the voice planner's frame fence. Linux reports the window;
 * macctl reports the frontmost app (older helpers without `front` fall back to the app list).
 */
async function frontKey(): Promise<string | null> {
  try {
    const f = await helper.call<{ id?: string; pid: number; app?: string; bundleId?: string }>('front', {}, 2000)
    return `${f.bundleId ?? f.app ?? ''}#${f.pid}#${f.id ?? ''}`
  } catch {
    const apps = await helper.call<RunningApp[]>('apps', {}, 2000).catch(() => [])
    const a = apps.find((x) => x.active)
    return a ? `${a.bundleId}#${a.pid}#` : null
  }
}

/** The app in front right now, unless it is Wren itself. */
async function frontApp(): Promise<string | null> {
  if (!helper.available) return null
  try {
    const apps = await helper.call<RunningApp[]>('apps', {}, 3000)
    const a = apps.find((x) => x.active)
    return a && a.pid !== process.pid ? a.name : null
  } catch {
    return null
  }
}

async function openVoiceBar(): Promise<void> {
  if (!store.getSettings().voice.enabled) return
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
    // Typing in the bar still works if the user says no.
    await systemPreferences.askForMediaAccess('microphone').catch(() => false)
  }
  if (voiceBar && !voiceBar.isDestroyed() && voiceBar.isVisible()) {
    // Pressing the shortcut again while the bar is up starts a new take.
    voice.begin()
    voiceBar.webContents.send('voice:listen')
    return
  }
  if (!voiceBar || voiceBar.isDestroyed()) {
    voiceBar = createVoiceBar()
    await new Promise<void>((resolve) => {
      voiceBar!.webContents.once('did-finish-load', () => resolve())
      setTimeout(resolve, 3000)
    })
  }
  // Remember where the user was before the bar takes focus: the work happens there.
  const front = await frontApp()
  if (front) voice.setTargetApp(front)
  voice.begin()
  voiceBar.show()
  voiceBar.focus()
  voiceBar.webContents.send('voice:listen')
}

function closeVoiceBar(): void {
  voice.cancel()
  if (voiceBar && !voiceBar.isDestroyed()) voiceBar.hide()
}

let voiceShortcut: string | null = null
/** (Re)binds the global shortcut. Returns an error message when the OS refuses it. */
function bindVoiceShortcut(v: VoiceSettings): string | null {
  if (voiceShortcut) globalShortcut.unregister(voiceShortcut)
  voiceShortcut = null
  if (!v.enabled || !v.shortcut) return null
  try {
    if (!globalShortcut.register(v.shortcut, () => void openVoiceBar())) return `快捷键 ${v.shortcut} 被其他应用占用了，换一个试试。`
  } catch {
    return `快捷键 ${v.shortcut} 的格式不对。`
  }
  voiceShortcut = v.shortcut
  return null
}

function createMainWindow(opts: { hidden?: boolean } = {}): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: 'Wren',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 14 },
    backgroundColor: '#00000000',
    vibrancy: process.platform === 'darwin' ? 'sidebar' : undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true
    }
  })
  if (!opts.hidden) mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => (mainWindow = null))
  // With background running on, closing hides the window (its browser tabs stay alive for scheduled runs).
  background.attach(mainWindow)
  // Links in chat open in the system browser; the app window itself never navigates away.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(process.env['ELECTRON_RENDERER_URL'] ?? 'file:')) e.preventDefault()
  })
  // The right panel's <webview>s host arbitrary sites: no preload, no Node, isolated.
  mainWindow.webContents.on('will-attach-webview', (_e, prefs, params) => {
    if (params.partition !== 'persist:wren-im') params.partition = 'persist:wren-browser'
    delete prefs.preload
    prefs.nodeIntegration = false
    prefs.nodeIntegrationInSubFrames = false
    prefs.contextIsolation = true
    prefs.sandbox = true
    if (params.src && !/^(https?:|about:blank)/i.test(params.src)) params.src = 'about:blank'
  })
  load(mainWindow)
}

async function permissionStatus(): Promise<PermissionStatus> {
  const status: PermissionStatus = {
    platform: process.platform,
    helperFound: process.platform === 'darwin' ? MacHelper.locate() !== null : helper.available,
    ...(process.platform === 'darwin' ? {} : { problem: helper.unavailableReason() || undefined }),
    accessibility: null,
    screenRecording: null
  }
  if (process.platform !== 'darwin' || !status.helperFound) return status
  try {
    const r = await helper.call<{ accessibility: boolean; screenRecording: boolean }>('permissions', {})
    status.accessibility = r.accessibility
    status.screenRecording = r.screenRecording
  } catch {
    /* helper failed to start; leave unknown */
  }
  return status
}

function registerIpc(): void {
  ipcMain.handle('settings:get', () => store.getSettings())
  ipcMain.handle('settings:update', async (_e, u: SettingsUpdate) => {
    const before = store.getSettings().voice
    const next = await store.updateSettings(u)
    if (u.background) background.applySettings()
    if (u.voice && (before.shortcut !== next.voice.shortcut || before.enabled !== next.voice.enabled)) {
      const err = bindVoiceShortcut(next.voice)
      if (err) throw new Error(err)
    }
    return next
  })

  ipcMain.handle('voice:state', () => voice.getState())
  ipcMain.handle('voice:open', () => openVoiceBar())
  ipcMain.handle('voice:close', () => closeVoiceBar())
  ipcMain.handle('voice:cancel', () => voice.cancel())
  ipcMain.handle('voice:setMode', (_e, mode: VoiceSettings['mode']) => voice.setMode(mode))
  ipcMain.handle('voice:audio', (_e, data: ArrayBuffer, mime: string) =>
    voice.handleAudio(new Uint8Array(data), typeof mime === 'string' ? mime : 'audio/webm')
  )
  ipcMain.handle('voice:text', (_e, text: string) => voice.handleText(String(text ?? '')))
  ipcMain.handle('voice:openConversation', () => {
    const id = voice.getState().conversationId
    closeVoiceBar()
    if (!id) return
    if (!mainWindow || mainWindow.isDestroyed()) createMainWindow()
    mainWindow?.show()
    mainWindow?.focus()
    send('voice:openConversation', id)
  })

  ipcMain.handle('memory:get', () => memory.read())
  /** Secrets never go into memory, whoever writes them: it is read into every conversation. */
  const noSecrets = (text: string): void => {
    const k = sensitiveKind(text)
    if (k) throw new Error(`记忆里不能放密码、密钥、卡号或验证码：这段${SENSITIVE_ZH[k]}。`)
  }
  ipcMain.handle('memory:setRules', (_e, text: string) => {
    noSecrets(String(text ?? ''))
    return memory.setRules(String(text ?? ''))
  })
  ipcMain.handle('memory:add', async (_e, text: string, kind?: string) => {
    noSecrets(String(text ?? ''))
    await memory.add({ text: String(text ?? ''), kind: isMemoryKind(kind) ? kind : 'other', source: 'user' })
    return memory.read()
  })
  ipcMain.handle('memory:update', async (_e, id: string, text: string, kind?: string) => {
    noSecrets(String(text ?? ''))
    await memory.update(String(id), { text: String(text ?? ''), kind: isMemoryKind(kind) ? kind : undefined }, 'user')
    return memory.read()
  })
  ipcMain.handle('memory:remove', async (_e, id: string) => {
    await memory.remove(String(id))
    return memory.read()
  })
  ipcMain.handle('memory:clear', async () => {
    await memory.clear()
    return memory.read()
  })
  ipcMain.handle('memory:open', async () => {
    await mkdir(memory.folder, { recursive: true })
    return (await shell.openPath(memory.folder)) === ''
  })

  ipcMain.handle('scheduler:get', () => schedulerView())
  ipcMain.handle('scheduler:create', async (_e, input: TaskInput) => {
    await scheduler.create(input, 'user')
    return schedulerView()
  })
  ipcMain.handle('scheduler:update', async (_e, id: string, patch: Partial<TaskInput>) => {
    await scheduler.update(String(id), patch ?? {})
    return schedulerView()
  })
  ipcMain.handle('scheduler:setEnabled', async (_e, id: string, on: boolean) => {
    await scheduler.setEnabled(String(id), !!on)
    return schedulerView()
  })
  ipcMain.handle('scheduler:remove', async (_e, id: string) => {
    await scheduler.remove(String(id))
    return schedulerView()
  })
  ipcMain.handle('scheduler:runNow', (_e, id: string) => {
    scheduler.runNow(String(id))
    return schedulerView()
  })
  ipcMain.handle('scheduler:stop', (_e, id: string) => {
    scheduler.stop(String(id))
    return schedulerView()
  })

  ipcMain.handle('conv:list', () => store.listConversations())
  ipcMain.handle('conv:get', (_e, id: string) => store.getConversation(id))
  ipcMain.handle('conv:new', async (_e, init?: { mode?: ConvMode; computerUse?: boolean; disabledPlugins?: string[] }) => {
    const c = store.newConversation({
      mode: init?.mode === 'chat' ? 'chat' : 'work',
      computerUse: !!init?.computerUse,
      disabledPlugins: Array.isArray(init?.disabledPlugins) ? init!.disabledPlugins.map(String) : []
    })
    await store.saveConversation(c)
    return c
  })
  const editConv = async (id: string, f: (c: Conversation) => void): Promise<void> => {
    const c = await store.getConversation(id)
    if (!c) return
    f(c)
    await store.saveConversation(c)
  }
  ipcMain.handle('conv:setMode', (_e, id: string, mode: ConvMode) =>
    editConv(id, (c) => {
      // Chat mode sends no tools, so it can only be chosen before any tool has run.
      if (mode === 'chat' && c.messages.some((m) => m.parts.some((p) => p.type === 'tool_call'))) return
      c.mode = mode === 'chat' ? 'chat' : 'work'
    })
  )
  ipcMain.handle('conv:setDisabledPlugins', (_e, id: string, ids: string[]) =>
    editConv(id, (c) => (c.disabledPlugins = Array.isArray(ids) ? ids.map(String) : []))
  )
  ipcMain.handle('conv:delete', (_e, id: string) => {
    runner.stop(id)
    bgRunner.stop(id)
    worklog.forget(id)
    return store.deleteConversation(id)
  })
  ipcMain.handle('conv:setComputerUse', (_e, id: string, on: boolean) => editConv(id, (c) => (c.computerUse = !!on)))

  ipcMain.handle('agent:send', (_e, id: string, parts: Part[]) => {
    if (bgRunner.isRunning(id)) throw new Error('定时任务正在这个对话里运行，等它跑完再发。')
    // Runs in the background; progress arrives as agent:event.
    void runner.send(id, parts).catch((err) => send('agent:event', { conversationId: id, error: errMsg(err), done: true }))
  })
  ipcMain.handle('agent:stop', (_e, id: string) => {
    runner.stop(id)
    // Stopping a scheduled run from its conversation stops the run (and records it as stopped).
    const task = scheduler.runningTaskId()
    if (bgRunner.isRunning(id) && task) scheduler.stop(task)
    bgRunner.stop(id)
  })
  ipcMain.handle('conv:compact', (_e, id: string, uptoMessageId?: string) => {
    if (bgRunner.isRunning(String(id))) throw new Error('定时任务正在这个对话里运行，等它跑完再压缩。')
    return runner.compact(String(id), typeof uptoMessageId === 'string' ? uptoMessageId : undefined)
  })
  ipcMain.handle('conv:contextUsage', (_e, id: string) => runner.contextUsage(String(id)).catch(() => null))
  ipcMain.on('hud:stop', () => {
    // The HUD stops whatever is driving the Mac.
    for (const id of runner.runningIds()) runner.stop(id)
  })

  // ---- Right panel tabs ----
  ipcMain.handle('browser:attach', (_e, tabId: string, webContentsId: number, kind: 'web' | 'im', extensionId?: string) => {
    if (kind === 'im' && extensionId) {
      browser.detach(tabId)
      im.attach(tabId, extensionId, webContentsId)
    } else {
      im.detach(tabId)
      browser.attach(tabId, webContentsId)
    }
  })
  ipcMain.handle('browser:detach', (_e, tabId: string) => {
    browser.detach(tabId)
    im.detach(tabId)
  })
  ipcMain.handle('browser:activate', (_e, tabId: string) => {
    browser.setActive(tabId)
    im.setActive(tabId)
  })
  ipcMain.handle('browser:tabs', (_e, tabs: BrowserTabInfo[]) => {
    browser.panelTabs = Array.isArray(tabs) ? tabs : []
  })
  ipcMain.on('browser:commandResult', (_e, reqId: string, ok: boolean, value: unknown) => {
    const p = pendingCommands.get(reqId)
    if (!p) return
    pendingCommands.delete(reqId)
    clearTimeout(p.timer)
    if (ok) p.resolve(value)
    else p.reject(new Error(String(value)))
  })
  ipcMain.handle('browser:history', (_e, q?: string) => (q ? history.search(q) : history.recent(24)))
  ipcMain.handle('browser:clearHistory', () => history.clear())
  ipcMain.handle('browser:pick', (): Promise<Attachment | null> => browser.pick())
  ipcMain.handle('browser:cancelPick', () => browser.cancelPick())
  ipcMain.handle('browser:pageAttachment', () => browser.pageAttachment())
  // "在默认浏览器中打开" on the address bar: web pages only.
  ipcMain.handle('browser:openExternal', async (_e, url: string) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false
    await shell.openExternal(url)
    return true
  })

  // ---- Files attached to a message ----
  ipcMain.handle('files:pick', async (): Promise<Attachment[]> => {
    const r = mainWindow
      ? await dialog.showOpenDialog(mainWindow, { properties: ['openFile', 'multiSelections'] })
      : await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] })
    if (r.canceled) return []
    const out: Attachment[] = []
    for (const path of r.filePaths.slice(0, 10)) out.push(await fileAttachment(path))
    return out
  })

  // ---- Plugins (MCP servers) ----
  ipcMain.handle('plugins:list', () => plugins.list())
  ipcMain.handle('plugins:catalog', () => plugins.catalog())
  ipcMain.handle('plugins:add', (_e, input: PluginInput) => plugins.add(input))
  ipcMain.handle('plugins:addFromCatalog', (_e, id: string, values: Record<string, string>) => plugins.addFromCatalog(id, values))
  ipcMain.handle('plugins:update', (_e, id: string, input: PluginInput) => plugins.update(id, input))
  ipcMain.handle('plugins:remove', (_e, id: string) => plugins.remove(id))
  ipcMain.handle('plugins:setEnabled', (_e, id: string, on: boolean) => plugins.setEnabled(id, !!on))
  ipcMain.handle('plugins:setToolPolicy', (_e, id: string, tool: string, policy: ToolPolicy) => plugins.setToolPolicy(id, tool, policy))
  ipcMain.handle('plugins:reconnect', (_e, id: string) => plugins.reconnect(id))
  ipcMain.handle('plugins:importCandidates', (_e, json?: string) => plugins.importCandidates(json))

  // ---- IM ----
  ipcMain.handle('im:extensions', () => im.extensions())
  ipcMain.handle('im:addExtension', (_e, input: ImExtensionInput) => im.addExtension(input))
  ipcMain.handle('im:updateExtension', (_e, id: string, input: ImExtensionInput) => im.updateExtension(id, input))
  ipcMain.handle('im:removeExtension', (_e, id: string) => im.removeExtension(id))
  ipcMain.handle('im:setExtensionEnabled', (_e, id: string, on: boolean) => im.setExtensionEnabled(id, !!on))
  ipcMain.handle('im:states', () => im.states())
  ipcMain.handle('im:snapshot', (_e, tabId?: string) => im.snapshot(tabId))
  ipcMain.handle('im:insert', (_e, text: string, opts?: { tabId?: string; replace?: boolean }) => im.insert(String(text), opts ?? {}))
  ipcMain.handle('im:setAutoSuggest', (_e, tabId: string, on: boolean) => im.setAutoSuggest(tabId, !!on))
  ipcMain.handle('im:suggest', async (_e, tabId?: string) => {
    const snap = await im.snapshot(tabId)
    if (snap) void runSuggest(snap)
    return !!snap
  })

  // ---- 更新 PPT 指标页 ----
  ipcMain.handle('deck:pickPptx', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, {
      title: '选要更新的 PPT',
      buttonLabel: '选这份',
      properties: ['openFile'],
      filters: [{ name: 'PowerPoint', extensions: ['pptx'] }]
    })
    if (r.canceled || !r.filePaths[0]) return null
    deckPicked.add(r.filePaths[0])
    return r.filePaths[0]
  })
  ipcMain.handle('deck:pickData', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, {
      title: '选输入数据',
      buttonLabel: '用这些数据',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '数据', extensions: ['csv', 'tsv', 'xlsx'] }]
    })
    if (r.canceled) return []
    for (const p of r.filePaths) deckPicked.add(p)
    return r.filePaths
  })
  ipcMain.handle('deck:analyze', async (_e, req: DeckRequest) => {
    const paths = [req?.pptx, ...(req?.data ?? [])]
    if (paths.some((p) => !p || !deckPicked.has(p))) throw new Error('只能读你在对话框里选的文件')
    deckRun?.abort()
    const ctrl = new AbortController()
    deckRun = ctrl
    try {
      const a = await deck.analyze(req, ctrl.signal)
      worklog.record(activeConvId, { kind: 'deck', key: a.id, at: Date.now(), deck: deckSnapshot(a) })
      return a
    } finally {
      if (deckRun === ctrl) deckRun = null
    }
  })
  ipcMain.handle('deck:cancel', () => deckRun?.abort())
  ipcMain.handle('deck:edit', async (_e, id: string, edit: DeckEdit) => {
    const a = await deck.edit(id, edit)
    worklog.record(worklog.owner(id) ?? activeConvId, { kind: 'deck', key: a.id, at: Date.now(), deck: deckSnapshot(a) })
    return a
  })
  ipcMain.handle('deck:write', async (_e, id: string, saveAs?: boolean) => {
    let out = await deck.defaultOutput(id)
    if (saveAs) {
      const r = await dialog.showSaveDialog(mainWindow!, {
        title: '另存为新的 PPT',
        defaultPath: out,
        filters: [{ name: 'PowerPoint', extensions: ['pptx'] }]
      })
      if (r.canceled || !r.filePath) return null
      out = r.filePath
    }
    const res = await deck.write(id, out)
    deckWritten.add(res.path)
    const a = deck.get(id)
    if (a) worklog.record(worklog.owner(id) ?? activeConvId, { kind: 'deck', key: id, at: Date.now(), deck: deckSnapshot(a, res) })
    return res
  })
  ipcMain.handle('deck:open', async (_e, path: string, reveal?: boolean) => {
    if (!deckWritten.has(path) && !deckPicked.has(path)) return false
    if (reveal) {
      shell.showItemInFolder(path)
      return true
    }
    return (await shell.openPath(path)) === ''
  })

  // ---- knowledge sources ----
  ipcMain.handle('knowledge:list', () => knowledge.list())
  ipcMain.handle('knowledge:add', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, {
      title: '选一个文件夹作为知识源',
      buttonLabel: '允许 Wren 读取',
      properties: ['openDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return null
    return knowledge.add(r.filePaths[0])
  })
  ipcMain.handle('knowledge:remove', (_e, id: string) => knowledge.remove(id))
  ipcMain.handle('knowledge:setEnabled', (_e, id: string, on: boolean) => knowledge.setEnabled(id, !!on))
  ipcMain.handle('knowledge:refresh', (_e, id: string) => knowledge.refresh(id))

  // ---- 有据回复 ----
  ipcMain.handle('grounded:generate', async (_e, req: GroundedRequest) => {
    const key = req.tabId ?? im.activeTabId() ?? ''
    groundedRuns.get(key)?.abort()
    const ctrl = new AbortController()
    groundedRuns.set(key, ctrl)
    try {
      const d = await grounded.generate(req ?? {}, ctrl.signal)
      const conv = (req?.fromDraftId && worklog.owner(req.fromDraftId)) || activeConvId
      worklog.record(conv, { kind: 'draft', key: d.id, at: Date.now(), draft: draftSnapshot(d, req) })
      return d
    } finally {
      if (groundedRuns.get(key) === ctrl) groundedRuns.delete(key)
    }
  })
  ipcMain.handle('grounded:cancel', (_e, tabId?: string) => groundedRuns.get(tabId ?? im.activeTabId() ?? '')?.abort())
  ipcMain.handle('grounded:recheck', (_e, id: string, text: string) => grounded.recheck(id, String(text)))
  ipcMain.handle('grounded:check', (_e, id: string) => grounded.check(id))
  ipcMain.handle('grounded:insert', async (_e, id: string, text: string, opts?: GroundedInsertOptions) => {
    try {
      const check = await grounded.insert(id, String(text), opts ?? {})
      worklog.patch(worklog.owner(id), id, (ev) => {
        if (ev.kind === 'draft') ev.draft.inserted = String(text)
      })
      return { ok: true, check }
    } catch (err) {
      if (err instanceof InsertBlocked) return { ok: false, check: err.check }
      throw err
    }
  })
  ipcMain.handle('grounded:metrics', () => groundedMetrics.summary())
  ipcMain.handle('grounded:openSource', async (_e, id: string, sourceId: string) => {
    const d = grounded.get(id)
    const src = d?.sources.find((s) => s.id === sourceId)
    if (!d || !src) return false
    if (src.kind === 'chat') return im.reveal(d.target.tabId, src.excerpt)
    // Only files from the folders the user approved, as listed in the draft.
    if (!src.file || !knowledge.list().some((f) => src.file!.startsWith(f.path))) return false
    return (await shell.openPath(src.file)) === ''
  })

  // ---- 总结成 SOP ----
  ipcMain.handle('sop:setActive', (_e, id: string | null) => {
    activeConvId = typeof id === 'string' && id ? id : null
  })
  ipcMain.handle('sop:summarize', async (_e, convId: string, hint?: string) => {
    sopRun?.abort()
    const ctrl = new AbortController()
    sopRun = ctrl
    try {
      return await sop.summarize(String(convId), String(hint ?? ''), ctrl.signal)
    } finally {
      if (sopRun === ctrl) sopRun = null
    }
  })
  ipcMain.handle('sop:cancel', () => sopRun?.abort())
  ipcMain.handle('sop:recheck', (_e, id: string, edit: SopDraftEdit) => sop.recheck(id, edit))
  ipcMain.handle('sop:save', (_e, id: string, edit: SopDraftEdit, replaceId?: string) => sop.save(id, edit, replaceId))
  const sopInfo = async (): Promise<SopLibraryInfo> => ({
    dir: sopDir,
    entries: await sopLibrary.list(),
    inKnowledge: knowledge.list().some((f) => resolve(f.path) === resolve(sopDir))
  })
  ipcMain.handle('sop:library', () => {
    sopLibrary.invalidate()
    return sopInfo()
  })
  ipcMain.handle('sop:read', async (_e, id: string) => (await sopLibrary.read(String(id)))?.text ?? null)
  ipcMain.handle('sop:remove', async (_e, id: string) => {
    await sopLibrary.remove(String(id))
    return sopInfo()
  })
  ipcMain.handle('sop:match', (_e, text: string) => sopLibrary.match(String(text ?? '').slice(0, 2000)))
  ipcMain.handle('sop:similar', (_e, convId: string) => sop.similar(String(convId)))
  ipcMain.handle('sop:open', async (_e, id?: string) => {
    if (!id) {
      await mkdir(sopDir, { recursive: true })
      return (await shell.openPath(sopDir)) === ''
    }
    const e = (await sopLibrary.list()).find((x) => x.id === id)
    if (!e) return false
    return (await shell.openPath(e.file)) === ''
  })
  ipcMain.handle('sop:pickDir', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, {
      title: '选一个文件夹存放 SOP',
      buttonLabel: '存在这里',
      defaultPath: sopDir,
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return sopInfo()
    sopDir = r.filePaths[0]
    sopLibrary.invalidate()
    await writeJSON(sopConfigFile, { dir: sopDir })
    return sopInfo()
  })
  ipcMain.handle('sop:addToKnowledge', async () => {
    await mkdir(sopDir, { recursive: true })
    if (!knowledge.list().some((f) => resolve(f.path) === resolve(sopDir))) await knowledge.add(sopDir)
    return sopInfo()
  })

  ipcMain.handle('permissions:check', () => permissionStatus())
  ipcMain.handle('permissions:request', async (_e, kind: 'accessibility' | 'screenRecording') => {
    if (process.platform !== 'darwin') return permissionStatus()
    await helper
      .call(kind === 'accessibility' ? 'request_accessibility' : 'request_screen_recording', {})
      .catch(() => {})
    const pane = kind === 'accessibility' ? 'Privacy_Accessibility' : 'Privacy_ScreenCapture'
    void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`)
    return permissionStatus()
  })
}

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|css|js|jsx|ts|tsx|py|go|rs|java|kt|swift|rb|php|c|h|cpp|hpp|cs|sh|sql|toml|ini|log|env\.example)$/i
const MEDIA: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

async function fileAttachment(path: string): Promise<Attachment> {
  const name = path.split(/[\\/]/).pop() ?? path
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  const size = (await stat(path)).size
  const base = { kind: 'file' as const, id: `file-${randomUUID()}`, label: name, name, size }
  if (MEDIA[ext]) {
    if (size > 20 * 1024 * 1024) throw new Error(`${name} 超过 20 MB，太大了。`)
    return { ...base, mediaType: MEDIA[ext], data: (await readFile(path)).toString('base64') }
  }
  if (TEXT_EXT.test(name) || size < 512 * 1024) {
    const buf = await readFile(path)
    // Treat it as text unless it has NUL bytes.
    if (!buf.subarray(0, 8000).includes(0)) {
      const text = buf.toString('utf8')
      return { ...base, mediaType: 'text/plain', text: text.length > 200000 ? `${text.slice(0, 200000)}\n…(已截断)` : text }
    }
  }
  throw new Error(`${name} 不是文本、PDF 或图片，暂时不能附加。`)
}

// One Wren per profile: opening it again brings the running (maybe hidden) window back.
const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) app.quit()
app.on('second-instance', () => void background.showWindow())

app.whenReady().then(async () => {
  if (!singleInstance) return
  await store.init()
  await Promise.all([history.init(), im.init(), knowledge.init(), groundedMetrics.init(), worklog.init()])
  const sopCfg = await readJSON<{ dir?: string }>(sopConfigFile)
  if (sopCfg?.dir) sopDir = sopCfg.dir
  void plugins.init().catch((err) => console.error('plugins init failed', err))
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' }
    ])
  )
  registerIpc()
  // The microphone is for the voice bar only; other permissions keep Electron's default (allowed).
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    if (permission !== 'media') return cb(true)
    const media = (details as { mediaTypes?: string[] }).mediaTypes ?? []
    cb(!!voiceBar && !voiceBar.isDestroyed() && wc === voiceBar.webContents && media.length > 0 && media.every((m) => m === 'audio'))
  })
  const startHidden = Background.startedHidden()
  const launchedAt = Date.now()
  createMainWindow({ hidden: startHidden })
  background.start()
  await scheduler.init()
  const shortcutErr = bindVoiceShortcut(store.getSettings().voice)
  if (shortcutErr) console.warn(shortcutErr)
  // Development aid: WREN_SMOKE_SCREENSHOT=/path/out.png saves a picture of the window and quits.
  const shotPath = process.env['WREN_SMOKE_SCREENSHOT']
  if (shotPath)
    setTimeout(async () => {
      const img = await mainWindow?.webContents.capturePage()
      if (img) await writeFile(shotPath, img.toPNG())
      app.exit(0)
    }, 6000)
  // Development aid: WREN_SMOKE_VOICE=/dir opens the voice bar, sends a typed command and a
  // pointing mark, saves pictures of the bar and the overlay, writes the bar's state and quits.
  const voiceDir = process.env['WREN_SMOKE_VOICE']
  if (voiceDir)
    setTimeout(async () => {
      await openVoiceBar()
      await voice.handleText(process.env['WREN_SMOKE_VOICE_TEXT'] ?? '往下滚')
      const at = screen.getPrimaryDisplay().bounds
      await companion.point({ x: at.x + 300, y: at.y + 300 }, '1. 点这里', false)
      await new Promise((r) => setTimeout(r, 800))
      const bar = await voiceBar?.webContents.capturePage()
      if (bar) await writeFile(join(voiceDir, 'voice-bar.png'), bar.toPNG())
      const overlay = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#companion'))
      const pic = await overlay?.webContents.capturePage({ x: 200, y: 200, width: 400, height: 200 })
      if (pic) await writeFile(join(voiceDir, 'companion.png'), pic.toPNG())
      const marks = await overlay?.webContents.executeJavaScript('document.querySelectorAll(".companion-mark").length')
      const barText = await voiceBar?.webContents.executeJavaScript('document.querySelector(".voice-bar")?.innerText ?? ""')
      await writeFile(join(voiceDir, 'voice-state.json'), JSON.stringify({ state: voice.getState(), marks, barText }, null, 2))
      app.exit(0)
    }, 4000)
  // Dock icon clicked: bring back the main window, hidden or closed.
  app.on('activate', () => {
    // macOS may send activate as a hidden login launch finishes; that one should stay hidden.
    if (startHidden && Date.now() - launchedAt < 3000) return
    void background.showWindow()
  })
})

app.on('will-quit', () => {
  scheduler.dispose()
  globalShortcut.unregisterAll()
  helper.stop()
  im.stop()
  void plugins.shutdown()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
