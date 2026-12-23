import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import type { MemoryItem, MemoryKind, MemoryView } from '@shared/types'
import { cleanText, itemsToMarkdown, MAX_ITEMS, MAX_RULES_CHARS, normalize, parseItems } from './format'

export const RULES_FILE = 'rules.md'
export const NOTES_FILE = 'memories.md'

export interface AddInput {
  text: string
  kind?: MemoryKind
  source: MemoryItem['source']
  convId?: string
}

export class MemoryFull extends Error {}

/**
 * Long-term memory as two Markdown files in one folder:
 * - rules.md: the user's own rules, free text (like CLAUDE.md). Only the user edits it.
 * - memories.md: notes, one per line. Wren adds them in conversations; the user can edit or delete any.
 * Every call reads the files again, so hand edits count at once. Writes are serialized and atomic.
 * Emits 'changed' with the new view after each write.
 */
export class MemoryStore extends EventEmitter {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private dir: () => string,
    private now: () => number = Date.now
  ) {
    super()
  }

  get folder(): string {
    return this.dir()
  }

  async read(): Promise<MemoryView> {
    const dir = this.dir()
    const rules = (await readText(join(dir, RULES_FILE))) ?? ''
    const notesPath = join(dir, NOTES_FILE)
    const notes = await readText(notesPath)
    let mtime = 0
    if (notes !== undefined) mtime = await fs.stat(notesPath).then((s) => Math.floor(s.mtimeMs), () => 0)
    return { rules, items: notes ? parseItems(notes, mtime) : [], dir }
  }

  async setRules(text: string): Promise<MemoryView> {
    await this.write(async () => {
      await this.save(RULES_FILE, String(text).replace(/\r\n/g, '\n').slice(0, MAX_RULES_CHARS))
    })
    return this.read()
  }

  /** Adds a note. The same note again (ignoring case, spaces, punctuation) returns the old one. */
  add(input: AddInput): Promise<{ item: MemoryItem; duplicate: boolean }> {
    return this.write(async (view) => {
      const text = cleanText(input.text)
      if (!text) throw new Error('A note cannot be empty.')
      const same = view.items.find((i) => normalize(i.text) === normalize(text))
      if (same) return { item: same, duplicate: true }
      if (view.items.length >= MAX_ITEMS)
        throw new MemoryFull(`Memory is full (${MAX_ITEMS} notes). Merge or delete old notes before adding new ones.`)
      const t = this.now()
      const item: MemoryItem = {
        id: newId(view.items),
        text,
        kind: input.kind ?? 'other',
        source: input.source,
        createdAt: t,
        updatedAt: t,
        ...(input.convId ? { convId: input.convId } : {})
      }
      await this.saveItems([...view.items, item])
      return { item, duplicate: false }
    })
  }

  update(id: string, patch: { text?: string; kind?: MemoryKind }, source: MemoryItem['source'], convId?: string): Promise<MemoryItem> {
    return this.write(async (view) => {
      const i = view.items.findIndex((x) => x.id === id)
      if (i < 0) throw new Error(`No note with id ${id}.`)
      const text = patch.text === undefined ? view.items[i].text : cleanText(patch.text)
      if (!text) throw new Error('A note cannot be empty. Delete it instead.')
      const item: MemoryItem = {
        ...view.items[i],
        text,
        kind: patch.kind ?? view.items[i].kind,
        source,
        updatedAt: this.now(),
        ...(convId ? { convId } : {})
      }
      const items = [...view.items]
      items[i] = item
      await this.saveItems(items)
      return item
    })
  }

  remove(id: string): Promise<boolean> {
    return this.write(async (view) => {
      const items = view.items.filter((x) => x.id !== id)
      if (items.length === view.items.length) return false
      await this.saveItems(items)
      return true
    })
  }

  /** Deletes every note. The user's rules stay. */
  clear(): Promise<void> {
    return this.write(async () => {
      await this.saveItems([])
    })
  }

  private write<T>(fn: (view: MemoryView) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      await fs.mkdir(this.dir(), { recursive: true })
      const out = await fn(await this.read())
      this.emit('changed', await this.read())
      return out
    })
    this.queue = run.catch(() => {})
    return run
  }

  private saveItems(items: MemoryItem[]): Promise<void> {
    return this.save(NOTES_FILE, itemsToMarkdown(items))
  }

  private async save(name: string, text: string): Promise<void> {
    const path = join(this.dir(), name)
    const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`
    await fs.writeFile(tmp, text, 'utf8')
    await fs.rename(tmp, path)
  }
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await fs.readFile(path, 'utf8')
  } catch {
    return undefined
  }
}

function newId(items: MemoryItem[]): string {
  const taken = new Set(items.map((i) => i.id))
  for (;;) {
    const id = 'm' + randomBytes(3).toString('hex')
    if (!taken.has(id)) return id
  }
}
