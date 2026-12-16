import { app, safeStorage } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Conversation, ConversationSummary, ProviderKind, Settings, SettingsUpdate } from '@shared/types'

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5'

interface StoredSettings extends Omit<Settings, 'anthropic' | 'openai' | 'deepseek'> {
  anthropic: Omit<Settings['anthropic'], 'hasKey'> & { encryptedKey?: string }
  openai: Omit<Settings['openai'], 'hasKey'> & { encryptedKey?: string }
  deepseek: Omit<Settings['deepseek'], 'hasKey'> & { encryptedKey?: string }
}

const DEFAULTS: StoredSettings = {
  provider: 'anthropic',
  anthropic: { model: DEFAULT_ANTHROPIC_MODEL, baseURL: '', effort: 'medium' },
  openai: { model: 'gpt-4.1', baseURL: 'https://api.openai.com/v1' },
  deepseek: { model: 'deepseek-flash', baseURL: 'https://api.deepseek.com', effort: 'high' },
  screenshotMaxEdge: 1456,
  hideWindowDuringComputerUse: true,
  maxSteps: 60,
  computerApproval: 'session'
}

function dataDir(): string {
  return app.getPath('userData')
}

async function readJSON<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(path, 'utf8')) as T
  } catch {
    return undefined
  }
}

async function writeJSON(path: string, value: unknown): Promise<void> {
  // Unique per call: concurrent writes to the same file must not share a temp file.
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(value), 'utf8')
  await fs.rename(tmp, path)
}

function encrypt(secret: string): string {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Keychain encryption is not available')
  return safeStorage.encryptString(secret).toString('base64')
}

function decrypt(blob?: string): string | undefined {
  if (!blob) return undefined
  try {
    return safeStorage.decryptString(Buffer.from(blob, 'base64'))
  } catch {
    return undefined
  }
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
        deepseek: { ...DEFAULTS.deepseek, ...saved.deepseek }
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
      computerApproval: s.computerApproval
    }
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

  newConversation(): Conversation {
    const now = Date.now()
    return { id: randomUUID(), title: '新对话', createdAt: now, updatedAt: now, messages: [], computerUse: false }
  }

  async saveConversation(conv: Conversation): Promise<void> {
    conv.updatedAt = Date.now()
    await writeJSON(join(this.convDir, `${conv.id}.json`), conv)
    await this.updateIndex((index) => [
      ...index.filter((c) => c.id !== conv.id),
      { id: conv.id, title: conv.title, updatedAt: conv.updatedAt }
    ])
  }

  async deleteConversation(id: string): Promise<void> {
    if (!/^[\w-]+$/.test(id)) return
    await fs.rm(join(this.convDir, `${id}.json`), { force: true })
    await this.updateIndex((index) => index.filter((c) => c.id !== id))
  }
}
