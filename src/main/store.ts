import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Conversation, ConversationSummary, ProviderKind, Settings, SettingsUpdate } from '@shared/types'
import { decrypt, encrypt, readJSON, writeJSON } from './util/files'

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5'

interface StoredSettings extends Omit<Settings, 'anthropic' | 'openai' | 'deepseek' | 'voice'> {
  anthropic: Omit<Settings['anthropic'], 'hasKey'> & { encryptedKey?: string }
  openai: Omit<Settings['openai'], 'hasKey'> & { encryptedKey?: string }
  deepseek: Omit<Settings['deepseek'], 'hasKey'> & { encryptedKey?: string }
  voice: Omit<Settings['voice'], 'hasKey'> & { encryptedKey?: string }
}

export const DEFAULT_VOICE: Omit<Settings['voice'], 'hasKey'> = {
  enabled: true,
  shortcut: 'Alt+Space',
  engine: 'openai',
  baseURL: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini-transcribe',
  language: 'zh',
  mode: 'drive'
}

const DEFAULTS: StoredSettings = {
  provider: 'anthropic',
  anthropic: { model: DEFAULT_ANTHROPIC_MODEL, baseURL: '', effort: 'medium' },
  openai: { model: 'gpt-4.1', baseURL: 'https://api.openai.com/v1' },
  deepseek: { model: 'deepseek-flash', baseURL: 'https://api.deepseek.com', effort: 'high' },
  screenshotMaxEdge: 1456,
  hideWindowDuringComputerUse: true,
  maxSteps: 60,
  computerApproval: 'session',
  browserFillOnly: false,
  imReplyStyle: '',
  voice: { ...DEFAULT_VOICE },
  memory: { enabled: true, autoSave: true },
  background: { keepRunning: true, openAtLogin: false },
  compaction: { auto: true, threshold: 80, contextWindow: 0 }
}

function dataDir(): string {
  return app.getPath('userData')
}

export class Store {
  private settings: StoredSettings = structuredClone(DEFAULTS)
  private convDir = ''
  /** Serializes read-modify-write of conversations/index.json. */
  private indexQueue: Promise<unknown> = Promise.resolve()

  private updateIndex(fn: (index: ConversationSummary[]) => ConversationSummary[]): Promise<void> {
    const run = this.indexQueue.then(async () => {
      const path = join(this.convDir, 'index.json')
      const index = (await readJSON<ConversationSummary[]>(path)) ?? []
      await writeJSON(path, fn(index))
    })
    this.indexQueue = run.catch(() => {})
    return run
  }

  async init(): Promise<void> {
    this.convDir = join(dataDir(), 'conversations')
    await fs.mkdir(this.convDir, { recursive: true })
    const saved = await readJSON<Partial<StoredSettings>>(join(dataDir(), 'settings.json'))
    if (saved) {
      this.settings = {
        ...DEFAULTS,
        ...saved,
        anthropic: { ...DEFAULTS.anthropic, ...saved.anthropic },
        openai: { ...DEFAULTS.openai, ...saved.openai },
        deepseek: { ...DEFAULTS.deepseek, ...saved.deepseek },
        voice: { ...DEFAULTS.voice, ...saved.voice },
        memory: { ...DEFAULTS.memory, ...saved.memory },
        background: { ...DEFAULTS.background, ...saved.background },
        compaction: { ...DEFAULTS.compaction, ...saved.compaction }
      }
    }
  }

  getSettings(): Settings {
    const s = this.settings
    return {
      provider: s.provider,
      anthropic: {
        model: s.anthropic.model,
        baseURL: s.anthropic.baseURL,
        effort: s.anthropic.effort,
        hasKey: !!s.anthropic.encryptedKey
      },
      openai: { model: s.openai.model, baseURL: s.openai.baseURL, hasKey: !!s.openai.encryptedKey },
      deepseek: {
        model: s.deepseek.model,
        baseURL: s.deepseek.baseURL,
        effort: s.deepseek.effort,
        hasKey: !!s.deepseek.encryptedKey
      },
      screenshotMaxEdge: s.screenshotMaxEdge,
      hideWindowDuringComputerUse: s.hideWindowDuringComputerUse,
      maxSteps: s.maxSteps,
      computerApproval: s.computerApproval,
      browserFillOnly: s.browserFillOnly ?? false,
      imReplyStyle: s.imReplyStyle ?? '',
      voice: {
        enabled: s.voice.enabled,
        shortcut: s.voice.shortcut,
        engine: s.voice.engine,
        baseURL: s.voice.baseURL,
        model: s.voice.model,
        language: s.voice.language,
        mode: s.voice.mode,
        hasKey: !!s.voice.encryptedKey
      },
      memory: { enabled: s.memory.enabled, autoSave: s.memory.autoSave },
      background: { keepRunning: s.background.keepRunning, openAtLogin: s.background.openAtLogin },
      compaction: { ...s.compaction }
    }
  }

  getVoiceKey(): string | undefined {
    return decrypt(this.settings.voice.encryptedKey)
  }

  getApiKey(provider: ProviderKind): string | undefined {
    return decrypt(this.settings[provider].encryptedKey)
  }

  async updateSettings(update: SettingsUpdate): Promise<Settings> {
    const s = this.settings
    if (update.provider) s.provider = update.provider
    for (const p of ['anthropic', 'openai', 'deepseek'] as const) {
      const u = update[p]
      if (!u) continue
      const { apiKey, ...rest } = u
      Object.assign(s[p], rest)
      if (apiKey === null || apiKey === '') delete s[p].encryptedKey
      else if (typeof apiKey === 'string') s[p].encryptedKey = encrypt(apiKey.trim())
    }
    if (update.screenshotMaxEdge) s.screenshotMaxEdge = Math.min(2576, Math.max(640, update.screenshotMaxEdge))
    if (update.hideWindowDuringComputerUse !== undefined) s.hideWindowDuringComputerUse = update.hideWindowDuringComputerUse
    if (update.maxSteps) s.maxSteps = Math.min(300, Math.max(1, update.maxSteps))
    if (update.computerApproval) s.computerApproval = update.computerApproval
    if (typeof update.browserFillOnly === 'boolean') s.browserFillOnly = update.browserFillOnly
    if (typeof update.imReplyStyle === 'string') s.imReplyStyle = update.imReplyStyle.slice(0, 2000)
    if (update.voice) {
      const { apiKey, ...v } = update.voice
      if (typeof v.enabled === 'boolean') s.voice.enabled = v.enabled
      if (typeof v.shortcut === 'string' && v.shortcut.trim()) s.voice.shortcut = v.shortcut.trim().slice(0, 60)
      if (v.engine === 'openai' || v.engine === 'local') s.voice.engine = v.engine
      if (typeof v.baseURL === 'string') s.voice.baseURL = v.baseURL.trim().slice(0, 300)
      if (typeof v.model === 'string') s.voice.model = v.model.trim().slice(0, 100)
      if (typeof v.language === 'string') s.voice.language = v.language.trim().slice(0, 10)
      if (v.mode === 'drive' || v.mode === 'guide') s.voice.mode = v.mode
      if (apiKey === null || apiKey === '') delete s.voice.encryptedKey
      else if (typeof apiKey === 'string') s.voice.encryptedKey = encrypt(apiKey.trim())
    }
    if (update.memory) {
      if (typeof update.memory.enabled === 'boolean') s.memory.enabled = update.memory.enabled
      if (typeof update.memory.autoSave === 'boolean') s.memory.autoSave = update.memory.autoSave
    }
    if (update.background) {
      if (typeof update.background.keepRunning === 'boolean') s.background.keepRunning = update.background.keepRunning
      if (typeof update.background.openAtLogin === 'boolean') s.background.openAtLogin = update.background.openAtLogin
    }
    if (update.compaction) {
      const c = update.compaction
      if (typeof c.auto === 'boolean') s.compaction.auto = c.auto
      if (typeof c.threshold === 'number' && Number.isFinite(c.threshold)) s.compaction.threshold = Math.round(Math.min(95, Math.max(50, c.threshold)))
      if (typeof c.contextWindow === 'number' && Number.isFinite(c.contextWindow))
        s.compaction.contextWindow = c.contextWindow <= 0 ? 0 : Math.round(Math.min(10_000_000, Math.max(8000, c.contextWindow)))
    }
    await writeJSON(join(dataDir(), 'settings.json'), s)
    return this.getSettings()
  }

  async listConversations(): Promise<ConversationSummary[]> {
    const index = (await readJSON<ConversationSummary[]>(join(this.convDir, 'index.json'))) ?? []
    return index.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async getConversation(id: string): Promise<Conversation | undefined> {
    if (!/^[\w-]+$/.test(id)) return undefined
    return readJSON<Conversation>(join(this.convDir, `${id}.json`))
  }

  newConversation(init: Partial<Pick<Conversation, 'mode' | 'computerUse' | 'disabledPlugins' | 'title' | 'guide' | 'voice'>> = {}): Conversation {
    const now = Date.now()
    return {
      id: randomUUID(),
      title: '新对话',
      createdAt: now,
      updatedAt: now,
      messages: [],
      computerUse: false,
      mode: 'work',
      disabledPlugins: [],
      ...init
    }
  }

  get dataDir(): string {
    return dataDir()
  }

  async saveConversation(conv: Conversation): Promise<void> {
    conv.updatedAt = Date.now()
    await writeJSON(join(this.convDir, `${conv.id}.json`), conv)
    await this.updateIndex((index) => {
      const next = index.filter((c) => c.id !== conv.id)
      // A conversation joins the sidebar list once it has a message.
      if (conv.messages.length) next.push({ id: conv.id, title: conv.title, updatedAt: conv.updatedAt })
      return next
    })
  }

  async deleteConversation(id: string): Promise<void> {
    if (!/^[\w-]+$/.test(id)) return
    await fs.rm(join(this.convDir, `${id}.json`), { force: true })
    await this.updateIndex((index) => index.filter((c) => c.id !== id))
  }
}
