import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { webContents, type WebContents } from 'electron'
import type { ImExtension, ImExtensionInput, ImMessage, ImSnapshot, ImTabState } from '@shared/types'
import { readJSON, writeJSON } from '../util/files'
import { imChatText, messageKey } from './format'
import { BUILTIN_EXTENSIONS, focusInputScript, hostMatches, inputTextScript, pollScript, watcherScript } from './extensions'

interface StoredExtensions {
  /** enabled flags of built-in extensions */
  builtin: Record<string, boolean>
  /** Selector overrides for built-ins. */
  overrides: Record<string, ImExtension['selectors']>
  custom: ImExtension[]
}

interface ImTab {
  tabId: string
  wc: WebContents
  /** Extension chosen when the tab was opened; re-resolved from the URL on navigation. */
  extensionId: string
  version: number
  snapshot: ImSnapshot | null
  lastIncomingKey: string
  autoSuggest: boolean
}

export { messageKey }

/**
 * Keeps track of the IM web apps open in the right panel: reads the open chat live (a watcher
 * script in the page plus a 1 s poll), exposes it to the model, and inserts drafts into the input.
 * It never presses send.
 */
export class ImHub extends EventEmitter {
  private data: StoredExtensions = { builtin: {}, overrides: {}, custom: [] }
  private tabs = new Map<string, ImTab>()
  private lastActive: string | null = null
  private timer: NodeJS.Timeout | null = null

  constructor(private file: string) {
    super()
  }

  async init(): Promise<void> {
    const saved = await readJSON<StoredExtensions>(this.file)
    if (saved) this.data = { builtin: saved.builtin ?? {}, overrides: saved.overrides ?? {}, custom: saved.custom ?? [] }
    this.timer = setInterval(() => void this.pollAll(), 1000)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  // ---------- extensions ----------

  extensions(): ImExtension[] {
    const builtins = BUILTIN_EXTENSIONS.map((e) => ({
      ...e,
      selectors: this.data.overrides[e.id] ?? e.selectors,
      enabled: this.data.builtin[e.id] ?? true
    }))
    return [...builtins, ...this.data.custom]
  }

  extension(id: string): ImExtension | undefined {
    return this.extensions().find((e) => e.id === id)
  }

  private async save(): Promise<void> {
    await writeJSON(this.file, this.data)
    this.emit('extensions')
  }

  private fromInput(input: ImExtensionInput): Omit<ImExtension, 'id' | 'builtin' | 'enabled'> {
    let url: URL
    try {
      url = new URL(input.homeUrl.trim())
    } catch {
      throw new Error('网址不是有效的 URL')
    }
    if (url.protocol !== 'https:') throw new Error('网址需要以 https:// 开头')
    if (!input.name.trim()) throw new Error('请填写名称')
    const host = url.hostname.replace(/^www\./, '')
    return {
      name: input.name.trim(),
      glyph: (input.glyph?.trim() || input.name.trim()).slice(0, 2),
      color: input.color || '#6b6259',
      homeUrl: url.toString(),
      hosts: [host],
      selectors: input.selectors
    }
  }

  async addExtension(input: ImExtensionInput): Promise<ImExtension> {
    const ext: ImExtension = { id: `custom-${randomUUID().slice(0, 8)}`, builtin: false, enabled: true, ...this.fromInput(input) }
    this.data.custom.push(ext)
    await this.save()
    return ext
  }

  async updateExtension(id: string, input: ImExtensionInput): Promise<void> {
    const builtin = BUILTIN_EXTENSIONS.find((e) => e.id === id)
    if (builtin) {
      // Built-ins keep their name and site; only the selectors can be overridden.
      if (input.selectors) this.data.overrides[id] = input.selectors
      else delete this.data.overrides[id]
    } else {
      const i = this.data.custom.findIndex((e) => e.id === id)
      if (i < 0) throw new Error('扩展不存在')
      this.data.custom[i] = { ...this.data.custom[i], ...this.fromInput(input) }
    }
    await this.save()
    for (const t of this.tabs.values()) if (t.extensionId === id) void this.install(t)
  }

  async removeExtension(id: string): Promise<void> {
    this.data.custom = this.data.custom.filter((e) => e.id !== id)
    await this.save()
  }

  async setExtensionEnabled(id: string, on: boolean): Promise<void> {
    if (BUILTIN_EXTENSIONS.some((e) => e.id === id)) this.data.builtin[id] = on
    else {
      const e = this.data.custom.find((x) => x.id === id)
      if (e) e.enabled = on
    }
    await this.save()
  }

  /** Which extension reads this URL: the tab's own one if it still matches, else any match. */
  private resolve(tab: ImTab): ImExtension | undefined {
    const url = tab.wc.isDestroyed() ? '' : tab.wc.getURL()
    const own = this.extension(tab.extensionId)
    if (own && (!url || hostMatches(url, own.hosts))) return own
    return this.extensions().find((e) => hostMatches(url, e.hosts)) ?? own
  }

  // ---------- tabs ----------

  attach(tabId: string, extensionId: string, webContentsId: number): void {
    const wc = webContents.fromId(webContentsId)
    if (!wc) return
    const prev = this.tabs.get(tabId)
    if (prev?.wc === wc) return
    const tab: ImTab = {
      tabId,
      wc,
      extensionId,
      version: -1,
      snapshot: null,
      lastIncomingKey: '',
      autoSuggest: prev?.autoSuggest ?? false
    }
    this.tabs.set(tabId, tab)
    this.lastActive = tabId
    const reinstall = (): void => void this.install(tab)
    wc.on('dom-ready', reinstall)
    wc.on('did-navigate-in-page', reinstall)
    wc.once('destroyed', () => {
      if (this.tabs.get(tabId) === tab) this.detach(tabId)
    })
    // IM apps open links in new windows; send those to the system browser instead of new windows.
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) this.emit('open-link', url)
      return { action: 'deny' }
    })
    void this.install(tab)
  }

  detach(tabId: string): void {
    this.tabs.delete(tabId)
    if (this.lastActive === tabId) this.lastActive = [...this.tabs.keys()].pop() ?? null
    this.emit('tab', tabId)
  }

  setActive(tabId: string): void {
    if (this.tabs.has(tabId)) this.lastActive = tabId
  }

  setAutoSuggest(tabId: string, on: boolean): void {
    const t = this.tabs.get(tabId)
    if (!t) return
    t.autoSuggest = on
    // Don't answer what was already there when the switch was turned on.
    const last = t.snapshot?.messages.at(-1)
    t.lastIncomingKey = last ? messageKey(last) : ''
    this.emit('tab', tabId)
  }

  states(): ImTabState[] {
    return [...this.tabs.values()].map((t) => ({ tabId: t.tabId, extensionId: t.extensionId, autoSuggest: t.autoSuggest, snapshot: t.snapshot }))
  }

  private async install(tab: ImTab): Promise<void> {
    const ext = this.resolve(tab)
    if (!ext || tab.wc.isDestroyed()) return
    try {
      await tab.wc.executeJavaScript(watcherScript(`${ext.id}:${JSON.stringify(ext.selectors ?? null).length}`, ext.selectors))
      tab.version = -1
    } catch {
      /* page not ready; the next dom-ready reinstalls */
    }
  }

  private async pollAll(): Promise<void> {
    await Promise.all([...this.tabs.values()].map((t) => this.poll(t)))
  }

  private async poll(tab: ImTab): Promise<void> {
    if (tab.wc.isDestroyed() || tab.wc.isLoading()) return
    const ext = this.resolve(tab)
    if (!ext) return
    let r: { v: number; snap?: Omit<ImSnapshot, 'tabId' | 'extensionId' | 'app' | 'url' | 'capturedAt'>; error?: string } | null
    try {
      r = await tab.wc.executeJavaScript(pollScript(tab.version))
    } catch {
      return
    }
    if (!r) {
      void this.install(tab)
      return
    }
    if (r.v === tab.version || !r.snap) return
    tab.version = r.v
    const snap: ImSnapshot = {
      tabId: tab.tabId,
      extensionId: ext.id,
      app: ext.name,
      url: tab.wc.getURL(),
      capturedAt: Date.now(),
      ...r.snap,
      ...(r.error ? { error: r.error } : {})
    }
    const prevTitle = tab.snapshot?.chatTitle
    tab.snapshot = snap
    this.emit('snapshot', snap)
    // A new message from the other side in the same chat: tell listeners (auto-suggest).
    const last = snap.messages.at(-1)
    if (!last) return
    const key = messageKey(last)
    if (prevTitle !== snap.chatTitle) {
      tab.lastIncomingKey = key
      return
    }
    if (key !== tab.lastIncomingKey) {
      tab.lastIncomingKey = key
      if (last.direction !== 'out' && last.sender !== '我' && tab.autoSuggest) this.emit('incoming', snap)
    }
  }

  /** Latest snapshot of a tab (default: the IM tab used last), read fresh from the page. */
  async snapshot(tabId?: string): Promise<ImSnapshot | null> {
    const tab = this.tabs.get(tabId ?? this.lastActive ?? '')
    if (!tab) return null
    tab.version = -1
    await this.poll(tab)
    return tab.snapshot
  }

  activeTabId(): string | null {
    return this.lastActive
  }

  /** What is in the chat's input box now. */
  async inputText(tabId?: string): Promise<string> {
    const tab = this.tabs.get(tabId ?? this.lastActive ?? '')
    if (!tab || tab.wc.isDestroyed()) return ''
    const ext = this.resolve(tab)
    return String(await tab.wc.executeJavaScript(inputTextScript(ext?.selectors)).catch(() => ''))
  }

  /** Scroll the chat to a message and flash it, so a source card can jump back to the original. */
  async reveal(tabId: string, text: string): Promise<boolean> {
    const tab = this.tabs.get(tabId)
    if (!tab || tab.wc.isDestroyed()) return false
    this.emit('focus-tab', tab.tabId)
    return !!(await tab.wc.executeJavaScript(revealScript(text)).catch(() => false))
  }

  /** Put text into the chat's input box. Does not send. */
  async insert(text: string, opts: { tabId?: string; replace?: boolean } = {}): Promise<{ tabId: string; chatTitle: string }> {
    const tab = this.tabs.get(opts.tabId ?? this.lastActive ?? '')
    if (!tab || tab.wc.isDestroyed()) throw new Error('右侧还没有打开 IM。先在右侧打开 WhatsApp、Telegram 等。')
    const ext = this.resolve(tab)
    this.emit('focus-tab', tab.tabId)
    tab.wc.focus()
    const r = (await tab.wc.executeJavaScript(focusInputScript(ext?.selectors, !!opts.replace), true)) as { ok?: true; error?: string }
    if (r.error) throw new Error(r.error)
    // insertText behaves like typing (an IME commit), so React/Lexical/Quill editors see a real input.
    const lines = text.replace(/\r\n/g, '\n').split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) {
        // Shift+Enter is a line break in every supported app; a plain Enter would send.
        tab.wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter', modifiers: ['shift'] })
        tab.wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers: ['shift'] })
        tab.wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter', modifiers: ['shift'] })
        // Input events and insertText travel separately; let the line break land first.
        await new Promise((r) => setTimeout(r, 60))
        await tab.wc.executeJavaScript('0').catch(() => {})
      }
      if (lines[i]) await tab.wc.insertText(lines[i])
    }
    const now = String(await tab.wc.executeJavaScript(inputTextScript(ext?.selectors)).catch(() => ''))
    const probe = lines.find((l) => l.trim())?.trim().slice(0, 12) ?? ''
    if (probe && !now.includes(probe)) throw new Error('没能把文字放进输入框，这个 IM 的输入框可能变了。')
    return { tabId: tab.tabId, chatTitle: tab.snapshot?.chatTitle ?? '' }
  }
}

/** The chat as text for the model. Labelled as untrusted: it is other people's words. */
export function snapshotText(s: ImSnapshot, limit = 40): string {
  return imChatText(s, limit)
}

/** Find the smallest visible element holding the start of the message, scroll to it and outline it. */
export function revealScript(text: string): string {
  const probe = text.replace(/\s+/g, ' ').trim().slice(0, 40)
  return `(() => {
  const probe = ${JSON.stringify(probe)}
  if (!probe) return false
  const norm = (s) => (s || '').replace(/\\s+/g, ' ')
  let best = null
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT)
  while (walk.nextNode()) {
    const el = walk.currentNode
    if (!el.getClientRects().length) continue
    const t = norm(el.innerText)
    if (t.includes(probe) && (!best || t.length < norm(best.innerText).length)) best = el
  }
  if (!best) return false
  best.scrollIntoView({ block: 'center', behavior: 'smooth' })
  const old = best.style.outline
  best.style.outline = '2px solid #d97757'
  best.style.outlineOffset = '2px'
  setTimeout(() => { best.style.outline = old }, 2200)
  return true
})()`
}
