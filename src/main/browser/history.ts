import type { BrowserHistoryEntry } from '@shared/types'
import { readJSON, writeJSON } from '../util/files'

const MAX = 300

/** Pages visited in the web tabs, for the new-tab page and the address bar suggestions. */
export class BrowserHistory {
  private entries: BrowserHistoryEntry[] = []
  private saveTimer: NodeJS.Timeout | null = null

  constructor(private file: string) {}

  async init(): Promise<void> {
    this.entries = (await readJSON<BrowserHistoryEntry[]>(this.file)) ?? []
  }

  visit(v: { url: string; title: string; favicon?: string }): void {
    if (!/^https?:/.test(v.url)) return
    const url = v.url.replace(/#.*$/, '')
    const e = this.entries.find((x) => x.url === url)
    const now = Date.now()
    if (e) {
      // Title and favicon updates for the same load should not count as visits.
      if (now - e.lastVisit > 30_000) e.visits++
      e.lastVisit = now
      if (v.title) e.title = v.title
      if (v.favicon) e.favicon = v.favicon
    } else this.entries.push({ url, title: v.title || url, favicon: v.favicon, visits: 1, lastVisit: now })
    if (this.entries.length > MAX) {
      this.entries.sort((a, b) => b.lastVisit - a.lastVisit)
      this.entries.length = MAX
    }
    if (!this.saveTimer)
      this.saveTimer = setTimeout(() => {
        this.saveTimer = null
        void writeJSON(this.file, this.entries)
      }, 2000)
  }

  recent(limit = 20): BrowserHistoryEntry[] {
    return [...this.entries].sort((a, b) => b.lastVisit - a.lastVisit).slice(0, limit)
  }

  search(q: string, limit = 8): BrowserHistoryEntry[] {
    const t = q.trim().toLowerCase()
    if (!t) return []
    return this.entries
      .filter((e) => e.url.toLowerCase().includes(t) || e.title.toLowerCase().includes(t))
      .sort((a, b) => b.visits - a.visits || b.lastVisit - a.lastVisit)
      .slice(0, limit)
  }

  async clear(): Promise<void> {
    this.entries = []
    await writeJSON(this.file, this.entries)
  }
}
