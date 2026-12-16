import { webContents, type WebContents, type NativeImage } from 'electron'
import type { Attachment, ImageData } from '@shared/types'
import {
  PICKER_SCRIPT,
  PICK_CANCEL_SCRIPT,
  focusRefScript,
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
  private wc: WebContents | null = null
  private waiters: Array<(wc: WebContents) => void> = []
  /** Asks the renderer to open the sidebar browser (set by main/index.ts). */
  requestOpen: () => void = () => {}

  attach(webContentsId: number): void {
    const wc = webContents.fromId(webContentsId)
    if (!wc) return
    this.wc = wc
    wc.once('destroyed', () => {
      if (this.wc === wc) this.wc = null
    })
    // Pages may not open windows; links meant for new windows open in the sidebar instead.
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void wc.loadURL(url)
      return { action: 'deny' }
    })
    for (const w of this.waiters.splice(0)) w(wc)
  }

  get isOpen(): boolean {
    return !!this.wc && !this.wc.isDestroyed()
  }

  async ensure(timeoutMs = 8000): Promise<WebContents> {
    if (this.wc && !this.wc.isDestroyed()) return this.wc
    this.requestOpen()
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('The sidebar browser did not open.')), timeoutMs)
      this.waiters.push((wc) => {
        clearTimeout(t)
        resolve(wc)
      })
    })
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
    const wc = await this.ensure()
    const target = normalizeUrl(url)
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
    return this.exec<SnapshotResult>(snapshotScript({ offset, maxChars }))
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
    if (opts.clear !== false) wc.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' })
    if (opts.clear !== false) wc.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' })
    if (value) await wc.insertText(value)
    if (opts.submit) await this.pressKey('Enter')
    await this.waitForLoad(8000)
    return `Typed into ${ref}${opts.submit ? ' and pressed Enter' : ''}.`
  }

  async pressKey(combo: string): Promise<string> {
    const wc = await this.ensure()
    const { key, modifiers } = parseKeyCombo(combo)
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
    return `Selected ${r.selected.join(', ')}.`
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
    if (this.wc && !this.wc.isDestroyed()) await this.wc.executeJavaScript(PICK_CANCEL_SCRIPT).catch(() => {})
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
