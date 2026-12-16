import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { KnowledgeFolder, KnowledgeHit } from '@shared/types'
import { readJSON, writeJSON } from '../util/files'
import { Bm25, chunkText } from './chunk'
import { DOC_EXT, TEXT_EXT, UNSUPPORTED_EXT, extOf, extractText } from './extract'

const MAX_FILES = 3000
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', 'dist', 'build', 'out', '__pycache__', '.venv', 'venv', '.next', 'target'])

interface Entry {
  folderId: string
  folderName: string
  file: string
  relPath: string
  heading: string
  lineStart: number
  lineEnd: number
  text: string
}

interface FolderIndex {
  index: Bm25<Entry>
  /** mtime of each file read, to skip work on the next refresh. */
  files: Map<string, { mtimeMs: number; entries: Entry[] }>
  builtAt: number
}

/**
 * Folders on this Mac that the user picked as knowledge sources. Only those folders are read,
 * nothing else: picking a folder is the approval. Files are read into memory and searched with
 * BM25; nothing is uploaded except the few passages that go into a draft request.
 */
export class KnowledgeBase extends EventEmitter {
  private folders: KnowledgeFolder[] = []
  private indexes = new Map<string, FolderIndex>()
  private building = new Map<string, Promise<FolderIndex>>()

  constructor(private file: string) {
    super()
  }

  async init(): Promise<void> {
    this.folders = (await readJSON<KnowledgeFolder[]>(this.file)) ?? []
  }

  list(): KnowledgeFolder[] {
    return this.folders.map((f) => ({ ...f }))
  }

  enabled(): KnowledgeFolder[] {
    return this.folders.filter((f) => f.enabled)
  }

  private async save(): Promise<void> {
    await writeJSON(this.file, this.folders)
    this.emit('changed', this.list())
  }

  async add(path: string): Promise<KnowledgeFolder> {
    const abs = resolve(path)
    const st = await fs.stat(abs).catch(() => null)
    if (!st?.isDirectory()) throw new Error('这不是一个文件夹')
    const existing = this.folders.find((f) => f.path === abs)
    if (existing) return existing
    const folder: KnowledgeFolder = { id: randomUUID().slice(0, 8), path: abs, name: basename(abs) || abs, enabled: true, addedAt: Date.now() }
    this.folders.push(folder)
    await this.save()
    void this.refresh(folder.id).catch(() => {})
    return folder
  }

  async remove(id: string): Promise<void> {
    this.folders = this.folders.filter((f) => f.id !== id)
    this.indexes.delete(id)
    await this.save()
  }

  async setEnabled(id: string, on: boolean): Promise<void> {
    const f = this.folders.find((x) => x.id === id)
    if (!f) return
    f.enabled = on
    await this.save()
  }

  /** Read the folder again (only files that changed are re-read). */
  async refresh(id: string): Promise<KnowledgeFolder | undefined> {
    const folder = this.folders.find((f) => f.id === id)
    if (!folder) return undefined
    const running = this.building.get(id)
    if (running) await running
    else {
      const job = this.build(folder)
      this.building.set(id, job)
      try {
        this.indexes.set(id, await job)
      } catch (err) {
        folder.stats = { files: 0, passages: 0, skipped: 0, indexedAt: Date.now(), error: String((err as Error).message ?? err) }
      } finally {
        this.building.delete(id)
      }
      await this.save()
    }
    return this.folders.find((f) => f.id === id)
  }

  private async build(folder: KnowledgeFolder): Promise<FolderIndex> {
    const prev = this.indexes.get(folder.id)
    const files = new Map<string, { mtimeMs: number; entries: Entry[] }>()
    let skipped = 0
    const paths = await walk(folder.path)
    for (const file of paths.slice(0, MAX_FILES)) {
      const ext = extOf(file)
      if (UNSUPPORTED_EXT[ext]) {
        skipped++
        continue
      }
      const st = await fs.stat(file).catch(() => null)
      if (!st) continue
      const cached = prev?.files.get(file)
      if (cached && cached.mtimeMs === st.mtimeMs) {
        files.set(file, cached)
        continue
      }
      const limit = DOC_EXT.has(ext) ? MAX_FILE_BYTES : MAX_TEXT_FILE_BYTES
      if (st.size > limit) {
        skipped++
        continue
      }
      try {
        const text = extractText(file, await fs.readFile(file))
        const relPath = relative(folder.path, file)
        const entries = chunkText(text).map((p) => ({ folderId: folder.id, folderName: folder.name, file, relPath, ...p }))
        files.set(file, { mtimeMs: st.mtimeMs, entries })
      } catch {
        skipped++
      }
    }
    skipped += Math.max(0, paths.length - MAX_FILES)
    const all = [...files.values()].flatMap((f) => f.entries)
    const index = new Bm25(all.map((e) => ({ item: e, text: `${e.relPath} ${e.heading}\n${e.text}` })))
    folder.stats = { files: files.size, passages: all.length, skipped, indexedAt: Date.now() }
    return { index, files, builtAt: Date.now() }
  }

  /** Search the enabled folders. Folders read more than a minute ago are refreshed first. */
  async search(query: string, k = 6): Promise<KnowledgeHit[]> {
    const folders = this.enabled()
    await Promise.all(
      folders.map(async (f) => {
        const idx = this.indexes.get(f.id)
        if (!idx || Date.now() - idx.builtAt > 60_000) await this.refresh(f.id)
      })
    )
    const hits = folders.flatMap((f) => this.indexes.get(f.id)?.index.search(query, k) ?? [])
    return hits
      .sort((a, b) => b.score - a.score)
      .slice(0, k)
      .map(({ item, score }) => ({ ...item, score }))
  }
}

async function walk(root: string): Promise<string[]> {
  const out: string[] = []
  const stack = [root]
  while (stack.length && out.length <= MAX_FILES) {
    const dir = stack.pop()!
    let items: import('node:fs').Dirent[]
    try {
      items = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const it of items) {
      if (it.name.startsWith('.') || it.name.startsWith('~$')) continue
      const p = join(dir, it.name)
      // Never follow links out of the folder the user picked.
      if (it.isSymbolicLink()) continue
      if (it.isDirectory()) {
        if (!SKIP_DIRS.has(it.name)) stack.push(p)
      } else if (it.isFile()) {
        const ext = extOf(it.name)
        if (TEXT_EXT.has(ext) || DOC_EXT.has(ext) || UNSUPPORTED_EXT[ext]) out.push(p)
      }
    }
  }
  return out.filter((p) => p.startsWith(root + sep) || p === root)
}
