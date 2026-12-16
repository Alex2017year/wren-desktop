import { webContents, type WebContents, type NativeImage } from 'electron'
import type { Attachment, BrowserCommand, BrowserTabInfo, ImageData } from '@shared/types'

type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never
import {
  ACTIVE_SUBMIT_SCRIPT,
  FILLED_FIELDS_SCRIPT,
  PICKER_SCRIPT,
  PICK_CANCEL_SCRIPT,
  focusRefScript,
  markFilledScript,
  submitReasonScript,
  pageTextScript,
  pointForRefScript,
  scrollScript,
  selectOptionScript,
  snapshotScript
} from './pageScripts'

export interface SnapshotResult {
  url: string
  title: string
  snapshot: string
  total: number
  truncated: boolean
  scroll: { y: number; height: number; viewport: number }
}

export interface FilledFields {
  url: string
  title: string
  fields: Array<{ ref: string; name: string; role: string; value: string | null }>
}

/** What the model is told when fill-only mode refuses a step. */
export const FILL_ONLY_HINT =
  'Fill-only mode is on: the user reviews and submits forms themselves. Leave this step to them, ' +
  'call browser_filled_fields, and tell the user what you filled.'

/** Roles whose click changes a value the user should review, like a form field. */
const TOGGLE_ROLES = new Set(['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'])

type ScriptError = { error: string }
const isError = (v: unknown): v is ScriptError => !!v && typeof v === 'object' && 'error' in v

/** Accelerator-style key names Electron's sendInputEvent understands. */
const KEY_ALIASES: Record<string, string> = {
  enter: 'Enter', return: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape', backspace: 'Backspace',
  delete: 'Delete', space: 'Space', arrowup: 'Up', up: 'Up', arrowdown: 'Down', down: 'Down',
  arrowleft: 'Left', left: 'Left', arrowright: 'Right', right: 'Right', home: 'Home', end: 'End',
  pageup: 'PageUp', page_up: 'PageUp', pagedown: 'PageDown', page_down: 'PageDown'
}
const MODIFIERS: Record<string, 'shift' | 'control' | 'alt' | 'meta'> = {
  shift: 'shift', ctrl: 'control', control: 'control', alt: 'alt', option: 'alt', opt: 'alt',
  cmd: 'meta', command: 'meta', meta: 'meta', super: 'meta'
}

export function parseKeyCombo(combo: string): { key: string; modifiers: Array<'shift' | 'control' | 'alt' | 'meta'> } {
  const parts = combo.split('+').map((p) => p.trim()).filter(Boolean)
  const modifiers: Array<'shift' | 'control' | 'alt' | 'meta'> = []
  let key = ''
  for (const p of parts) {
    const m = MODIFIERS[p.toLowerCase()]
    if (m && parts.length > 1) modifiers.push(m)
    else key = KEY_ALIASES[p.toLowerCase()] ?? (p.length === 1 ? p : p[0].toUpperCase() + p.slice(1))
  }
  if (!key) throw new Error(`No key in "${combo}"`)
  return { key, modifiers }
}

export function normalizeUrl(input: string): string {
  const s = input.trim()
  if (/^(https?|file|about|data):/i.test(s)) return s
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(s) || /^localhost(:\d+)?(\/.*)?$/.test(s)) return `https://${s}`
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`
}

function toImage(img: NativeImage, maxWidth: number): ImageData {
  const size = img.getSize()
  const scaled = size.width > maxWidth ? img.resize({ width: maxWidth, quality: 'good' }) : img
  return { mediaType: 'image/jpeg', data: scaled.toJPEG(82).toString('base64') }
}

/**
 * Owns the sidebar browser's WebContents (the renderer's <webview>) and implements every
 * browser action the agent and the UI need.
 */
export class BrowserController {
  private tabs = new Map<string, WebContents>()
  private active: string | null = null
  private waiters = new Map<string, Array<(wc: WebContents) => void>>()
  /** Every tab of the right panel (web, IM and new-tab pages), as the renderer last reported them. */
  panelTabs: BrowserTabInfo[] = []
  /** Sends a command to the right panel and resolves with its answer (set by main/index.ts). */
  command: (cmd: DistributiveOmit<BrowserCommand, 'reqId'>) => Promise<unknown> = async () => {
    throw new Error('The browser panel is not available.')
  }
  /**
   * Fill-only mode (set by main/index.ts from settings): the agent may fill in fields, but clicks that
   * submit, save or send, and Enter, are refused, and changed fields are outlined for the user to review.
   */
  fillOnly: () => boolean = () => false
  /** Called on every page load in a web tab (history). */
  onVisit: (v: { url: string; title: string; favicon?: string }) => void = () => {}

  attach(tabId: string, webContentsId: number): void {
    const wc = webContents.fromId(webContentsId)
    if (!wc) return
    if (this.tabs.get(tabId) === wc) return
    this.tabs.set(tabId, wc)
    if (!this.active) this.active = tabId
    wc.once('destroyed', () => {
      if (this.tabs.get(tabId) === wc) this.detach(tabId)
    })
    // Pages may not open windows; links meant for new windows open in a new tab instead.
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void this.command({ op: 'open', url, newTab: true }).catch(() => {})
      return { action: 'deny' }
    })
    let favicon: string | undefined
    wc.on('page-favicon-updated', (_e, icons) => {
      favicon = icons.find((i) => /^https:/.test(i))
      if (favicon) this.onVisit({ url: wc.getURL(), title: wc.getTitle(), favicon })
    })
    wc.on('did-navigate', () => (favicon = undefined))
    wc.on('page-title-updated', () => {
      const url = wc.getURL()
      if (/^https?:/.test(url)) this.onVisit({ url, title: wc.getTitle(), favicon })
    })
    for (const w of this.waiters.get(tabId)?.splice(0) ?? []) w(wc)
    for (const w of this.waiters.get('*')?.splice(0) ?? []) w(wc)
  }

  detach(tabId: string): void {
    this.tabs.delete(tabId)
    if (this.active === tabId) this.active = [...this.tabs.keys()].pop() ?? null
  }

  /** The user (or the agent) switched to a web tab: browser tools act on it from now on. */
  setActive(tabId: string): void {
    if (this.tabs.has(tabId)) this.active = tabId
  }

  get isOpen(): boolean {
    return !!this.current
  }

  private get current(): WebContents | null {
    const wc = this.active ? this.tabs.get(this.active) : undefined
    return wc && !wc.isDestroyed() ? wc : null
  }

  private waitFor(tabId: string, timeoutMs: number): Promise<WebContents> {
    const existing = this.tabs.get(tabId)
    if (existing && !existing.isDestroyed()) return Promise.resolve(existing)
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('The browser tab did not open.')), timeoutMs)
      const list = this.waiters.get(tabId) ?? []
      list.push((wc) => {
        clearTimeout(t)
        resolve(wc)
      })
      this.waiters.set(tabId, list)
    })
  }

  /** Open a URL in a web tab of the right panel (a new tab, or the current new-tab page). */
  async openTab(url: string, newTab: boolean): Promise<{ tabId: string; wc: WebContents }> {
    const tabId = (await this.command({ op: 'open', url, newTab })) as string
    const wc = await this.waitFor(tabId, 10000)
    this.active = tabId
    return { tabId, wc }
  }

  async switchTab(tabId: string): Promise<void> {
    await this.command({ op: 'switch', tabId })
    if (this.tabs.has(tabId)) this.active = tabId
  }

  async closeTab(tabId: string): Promise<void> {
    await this.command({ op: 'close', tabId })
  }

  async ensure(): Promise<WebContents> {
    const wc = this.current
    if (wc) return wc
    return (await this.openTab('about:blank', false)).wc
  }

  private async exec<T>(script: string, userGesture = false): Promise<T> {
    const wc = await this.ensure()
    return (await wc.executeJavaScript(script, userGesture)) as T
  }

  async waitForLoad(timeoutMs = 15000): Promise<void> {
    const wc = await this.ensure()
    if (!wc.isLoading()) return
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(t)
        wc.removeListener('did-stop-loading', done)
        resolve()
      }
      const t = setTimeout(done, timeoutMs)
      wc.on('did-stop-loading', done)
    })
  }

  async navigate(url: string): Promise<{ url: string; title: string }> {
    const target = normalizeUrl(url)
    if (!this.current) {
      const { wc } = await this.openTab(target, false)
      await new Promise((r) => setTimeout(r, 300))
      await this.waitForLoad()
      return { url: wc.getURL(), title: wc.getTitle() }
    }
    const wc = await this.ensure()
    try {
      await wc.loadURL(target)
    } catch (e) {
      // Aborted loads (redirects, downloads) reject but the page may still be fine.
      if (!wc.getURL()) throw e
    }
    await this.waitForLoad()
    return { url: wc.getURL(), title: wc.getTitle() }
  }

  async back(): Promise<string> {
    const wc = await this.ensure()
    if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
    await this.waitForLoad()
    return wc.getURL()
  }

  async forward(): Promise<string> {
    const wc = await this.ensure()
    if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
    await this.waitForLoad()
    return wc.getURL()
  }

  async snapshot(offset = 0, maxChars = 24000): Promise<SnapshotResult> {
    return this.exec<SnapshotResult>(snapshotScript({ offset, maxChars, fillOnly: this.fillOnly() }))
  }

  async pageText(offset = 0, maxChars = 20000): Promise<{ url: string; title: string; text: string; total: number; truncated: boolean }> {
    return this.exec(pageTextScript(offset, maxChars))
  }

  private async pointFor(ref: string): Promise<{ x: number; y: number; note: string }> {
    const p = await this.exec<{ x: number; y: number; covered: boolean; coveredBy: string | null } | ScriptError>(
      pointForRefScript(ref)
    )
    if (isError(p)) throw new Error(p.error)
    const zoom = (await this.ensure()).getZoomFactor()
    const note = p.covered ? ` Note: another element (${p.coveredBy}) covers its centre; the click may have hit that.` : ''
    return { x: Math.round(p.x * zoom), y: Math.round(p.y * zoom), note }
  }

  /** Real (trusted) mouse events, so pages behave as with a person clicking. */
  async click(ref: string, opts: { double?: boolean; button?: 'left' | 'right' } = {}): Promise<string> {
    const wc = await this.ensure()
    let toggle = false
    if (this.fillOnly()) {
      const r = await this.exec<{ reason: string; role: string } | ScriptError>(submitReasonScript(ref))
      if (isError(r)) throw new Error(r.error)
      if (r.reason) throw new Error(`Did not click ${ref}: ${r.reason}. ${FILL_ONLY_HINT}`)
      toggle = TOGGLE_ROLES.has(r.role)
    }
    const { x, y, note } = await this.pointFor(ref)
    const button = opts.button ?? 'left'
    wc.sendInputEvent({ type: 'mouseMove', x, y })
    const clicks = opts.double ? 2 : 1
    for (let i = 1; i <= clicks; i++) {
      wc.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount: i })
      wc.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount: i })
    }
    await new Promise((r) => setTimeout(r, 250))
    await this.waitForLoad(8000)
    if (toggle) await this.markFilled(ref)
    return `Clicked ${ref}.${note}`
  }

  async hover(ref: string): Promise<string> {
    const wc = await this.ensure()
    const { x, y } = await this.pointFor(ref)
    wc.sendInputEvent({ type: 'mouseMove', x, y })
    await new Promise((r) => setTimeout(r, 200))
    return `Hovering ${ref}.`
  }

  async type(ref: string, value: string, opts: { clear?: boolean; submit?: boolean } = {}): Promise<string> {
    const wc = await this.ensure()
    const r = await this.exec<{ ok: true } | ScriptError>(focusRefScript(ref, opts.clear ?? true))
    if (isError(r)) throw new Error(r.error)
    if (opts.clear !== false) {
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' })
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' })
      // Key events and insertText travel separately; a late Backspace would eat the last character.
      await new Promise((r) => setTimeout(r, 60))
      await wc.executeJavaScript('0').catch(() => {})
    }
    if (value) await wc.insertText(value)
    if (this.fillOnly()) {
      await this.markFilled(ref)
      return `Typed into ${ref}.${opts.submit ? ` Did not press Enter. ${FILL_ONLY_HINT}` : ''}`
    }
    if (opts.submit) await this.pressKey('Enter')
    await this.waitForLoad(8000)
    return `Typed into ${ref}${opts.submit ? ' and pressed Enter' : ''}.`
  }

  async pressKey(combo: string): Promise<string> {
    const wc = await this.ensure()
    const { key, modifiers } = parseKeyCombo(combo)
    if (this.fillOnly()) {
      // Enter submits forms and sends messages; Space presses a focused button.
      if (key === 'Enter') throw new Error(`Did not press ${combo}: Enter can submit or send. ${FILL_ONLY_HINT}`)
      if (key === 'Space') {
        const r = await this.exec<{ reason: string }>(ACTIVE_SUBMIT_SCRIPT)
        if (r.reason) throw new Error(`Did not press ${combo}: the focused element ${r.reason}. ${FILL_ONLY_HINT}`)
      }
    }
    wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers })
    if (key.length === 1 || key === 'Enter' || key === 'Space') {
      wc.sendInputEvent({ type: 'char', keyCode: key === 'Enter' ? '\r' : key === 'Space' ? ' ' : key, modifiers })
    }
    wc.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers })
    await new Promise((r) => setTimeout(r, 150))
    return `Pressed ${combo}.`
  }

  async selectOption(ref: string, values: string[]): Promise<string> {
    const r = await this.exec<{ ok: true; selected: string[] } | ScriptError>(selectOptionScript(ref, values))
    if (isError(r)) throw new Error(r.error)
    if (this.fillOnly()) await this.markFilled(ref)
    return `Selected ${r.selected.join(', ')}.`
  }

  private async markFilled(ref: string): Promise<void> {
    await this.exec(markFilledScript(ref)).catch(() => {})
  }

  /** Fill-only mode: the fields the agent changed on the current page, as they read now. */
  async filledFields(): Promise<FilledFields> {
    return this.exec<FilledFields>(FILLED_FIELDS_SCRIPT)
  }

  async scroll(direction: 'up' | 'down' | 'left' | 'right', amount: number, ref?: string): Promise<string> {
    const r = await this.exec<{ ok: true; y: number; height: number; viewport: number } | ScriptError>(
      scrollScript(direction, amount, ref)
    )
    if (isError(r)) throw new Error(r.error)
    return `Scrolled ${direction}. Page offset ${r.y}px of ${r.height}px (viewport ${r.viewport}px).`
  }

  async screenshot(maxWidth = 1280): Promise<ImageData> {
    const wc = await this.ensure()
    return toImage(await wc.capturePage(), maxWidth)
  }

  /** Lets the user click an element in the page; resolves with an attachment, or null on Escape. */
  async pick(): Promise<Attachment | null> {
    const wc = await this.ensure()
    wc.focus()
    const info = await wc.executeJavaScript(PICKER_SCRIPT, true)
    if (!info) return null
    let image: ImageData | undefined
    try {
      const zoom = wc.getZoomFactor()
      const pad = 6
      const r = info.rect
      const rect = {
        x: Math.max(0, Math.round((r.x - pad) * zoom)),
        y: Math.max(0, Math.round((r.y - pad) * zoom)),
        width: Math.max(1, Math.round((r.width + pad * 2) * zoom)),
        height: Math.max(1, Math.round((r.height + pad * 2) * zoom))
      }
      if (rect.width > 4 && rect.height > 4) image = toImage(await wc.capturePage(rect), 800)
    } catch {
      /* the crop is optional */
    }
    const label = `${info.tag}${info.name ? ` · ${String(info.name).slice(0, 40)}` : ''}`
    return { kind: 'element', id: `el-${Date.now()}`, label, ...info, image }
  }

  async cancelPick(): Promise<void> {
    await this.current?.executeJavaScript(PICK_CANCEL_SCRIPT).catch(() => {})
  }

  async pageAttachment(): Promise<Attachment> {
    const t = await this.pageText(0, 30000)
    return {
      kind: 'page',
      id: `page-${Date.now()}`,
      label: t.title || t.url,
      url: t.url,
      title: t.title,
      text: t.text,
      truncated: t.truncated
    }
  }
}
