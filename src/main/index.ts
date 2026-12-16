import { app, BrowserWindow, ipcMain, Menu, screen, shell, globalShortcut } from 'electron'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import type { Attachment, Part, PermissionStatus, SettingsUpdate } from '@shared/types'
import { Store } from './store'
import { BrowserController } from './browser/controller'
import { MacHelper } from './computer/macHelper'
import { ScreenCapturer } from './computer/screen'
import { ComputerRuntime } from './computer/runtime'
import { AgentRunner } from './agent/runner'
import { AnthropicProvider } from './agent/providers/anthropic'
import { OpenAIProvider } from './agent/providers/openai'
import { deepseekAcceptsImages } from './agent/models'
import type { Provider } from './agent/providers/types'
import { buildTools } from './tools/registry'

const store = new Store()
const browser = new BrowserController()
const helper = new MacHelper()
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

const computer = new ComputerRuntime({
  helper,
  capturer,
  settings: () => store.getSettings(),
  mainWindow: () => mainWindow,
  createHud
})

function makeProvider(): Provider {
  const s = store.getSettings()
  if (s.provider === 'openai')
    return new OpenAIProvider({ apiKey: store.getApiKey('openai') ?? null, baseURL: s.openai.baseURL, model: s.openai.model })
  if (s.provider === 'deepseek')
    return new OpenAIProvider({
      kind: 'deepseek',
      apiKey: store.getApiKey('deepseek') ?? process.env.DEEPSEEK_API_KEY ?? null,
      baseURL: s.deepseek.baseURL || 'https://api.deepseek.com',
      model: s.deepseek.model,
      extraBody: { reasoning_effort: s.deepseek.effort },
      history: { reasoningContent: s.deepseek.effort !== 'none', images: deepseekAcceptsImages(s.deepseek.model) }
    })
  return new AnthropicProvider({
    apiKey: store.getApiKey('anthropic') ?? null,
    baseURL: s.anthropic.baseURL,
    model: s.anthropic.model,
    effort: s.anthropic.effort
  })
}

const runner = new AgentRunner({
  store,
  provider: makeProvider,
  tools: (opts) => buildTools({ browser, helper, capturer }, opts),
  computer,
  emit: (e) => mainWindow?.webContents.send('agent:event', e)
})

browser.requestOpen = () => mainWindow?.webContents.send('browser:open')

function createMainWindow(): void {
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
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => (mainWindow = null))
  // Links in chat open in the system browser; the app window itself never navigates away.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(process.env['ELECTRON_RENDERER_URL'] ?? 'file:')) e.preventDefault()
  })
  // The sidebar <webview> hosts arbitrary sites: no preload, no Node, isolated.
  mainWindow.webContents.on('will-attach-webview', (_e, prefs, params) => {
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
    helperFound: MacHelper.locate() !== null,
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
  ipcMain.handle('settings:update', (_e, u: SettingsUpdate) => store.updateSettings(u))

  ipcMain.handle('conv:list', () => store.listConversations())
  ipcMain.handle('conv:get', (_e, id: string) => store.getConversation(id))
  ipcMain.handle('conv:new', async () => {
    const c = store.newConversation()
    await store.saveConversation(c)
    return c
  })
  ipcMain.handle('conv:delete', (_e, id: string) => {
    runner.stop(id)
    return store.deleteConversation(id)
  })
  ipcMain.handle('conv:setComputerUse', async (_e, id: string, on: boolean) => {
    const c = await store.getConversation(id)
    if (!c) return
    c.computerUse = !!on
    await store.saveConversation(c)
  })

  ipcMain.handle('agent:send', (_e, id: string, parts: Part[]) => {
    // Runs in the background; progress arrives as agent:event.
    void runner.send(id, parts).catch((err) =>
      mainWindow?.webContents.send('agent:event', { conversationId: id, error: String(err?.message ?? err), done: true })
    )
  })
  ipcMain.handle('agent:stop', (_e, id: string) => runner.stop(id))
  ipcMain.on('hud:stop', () => {
    // The HUD stops whatever is driving the Mac.
    for (const id of runner.runningIds()) runner.stop(id)
  })

  ipcMain.handle('browser:attach', (_e, webContentsId: number) => browser.attach(webContentsId))
  ipcMain.handle('browser:pick', (): Promise<Attachment | null> => browser.pick())
  ipcMain.handle('browser:cancelPick', () => browser.cancelPick())
  ipcMain.handle('browser:pageAttachment', () => browser.pageAttachment())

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

app.whenReady().then(async () => {
  await store.init()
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
  createMainWindow()
  // Development aid: WREN_SMOKE_SCREENSHOT=/path/out.png saves a picture of the window and quits.
  const shotPath = process.env['WREN_SMOKE_SCREENSHOT']
  if (shotPath)
    setTimeout(async () => {
      const img = await mainWindow?.webContents.capturePage()
      if (img) await writeFile(shotPath, img.toPNG())
      app.exit(0)
    }, 6000)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  helper.stop()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
