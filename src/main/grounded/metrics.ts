import type { GroundedMetricsSummary } from '@shared/types'
import { readJSON, writeJSON } from '../util/files'
import { figures } from './gate'

/** One draft. No message text is kept on disk, only timings and how much was changed. */
export interface MetricRecord {
  id: string
  app: string
  createdAt: number
  /** ms from the request to the draft */
  ms: number
  gateOk: boolean
  insertedAt?: number
  sentAt?: number
  editRatio?: number
  factEdit?: boolean
}

interface Pending {
  id: string
  tabId: string
  chatTitle: string
  text: string
  insertedAt: number
  /** Outgoing messages already there at insert time. */
  seen: Set<string>
}

const KEEP = 500
const WATCH_MS = 30 * 60_000

/** Levenshtein distance over characters, capped so long texts stay cheap. */
export function editDistance(a: string, b: string): number {
  a = a.slice(0, 2000)
  b = b.slice(0, 2000)
  if (a === b) return 0
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]
}

const squash = (s: string): string => s.replace(/\s+/g, '').trim()

/** Share of the inserted draft the user changed before sending (0 = sent as is), and whether a figure changed. */
export function compareSent(inserted: string, sent: string): { editRatio: number; factEdit: boolean } {
  const a = squash(inserted)
  const b = squash(sent)
  const editRatio = Math.min(1, editDistance(a, b) / Math.max(1, a.length, b.length))
  const fa = figures(inserted).sort().join(',')
  const fb = figures(sent).sort().join(',')
  return { editRatio, factEdit: fa !== fb }
}

/**
 * Tracks the two numbers the P0 is judged by: how long until there is a sendable draft, and how
 * often the user still changes a fact before sending. The sent message is matched by watching
 * the chat for the next outgoing message after an insert.
 */
export class GroundedMetrics {
  private records: MetricRecord[] = []
  private pending: Pending[] = []

  constructor(private file?: string) {}

  async init(): Promise<void> {
    if (this.file) this.records = (await readJSON<MetricRecord[]>(this.file)) ?? []
  }

  private save(): void {
    if (this.file) void writeJSON(this.file, this.records.slice(-KEEP)).catch(() => {})
  }

  drafted(r: MetricRecord): void {
    this.records.push(r)
    this.records = this.records.slice(-KEEP)
    this.save()
  }

  inserted(id: string, tabId: string, chatTitle: string, text: string, outgoingKeys: string[]): void {
    const r = this.records.find((x) => x.id === id)
    if (r) r.insertedAt = Date.now()
    this.pending = this.pending.filter((p) => p.tabId !== tabId)
    this.pending.push({ id, tabId, chatTitle, text, insertedAt: Date.now(), seen: new Set(outgoingKeys) })
    this.save()
  }

  /** Feed every chat read here; the first new outgoing message after an insert is the sent one. */
  observe(tabId: string, chatTitle: string, outgoing: { key: string; text: string }[]): void {
    const now = Date.now()
    this.pending = this.pending.filter((p) => now - p.insertedAt < WATCH_MS)
    const p = this.pending.find((x) => x.tabId === tabId)
    if (!p || p.chatTitle !== chatTitle) return
    const sent = outgoing.find((m) => !p.seen.has(m.key))
    if (!sent) return
    this.pending = this.pending.filter((x) => x !== p)
    const r = this.records.find((x) => x.id === p.id)
    if (!r) return
    Object.assign(r, { sentAt: now }, compareSent(p.text, sent.text))
    this.save()
  }

  summary(last = 50): GroundedMetricsSummary {
    const rs = this.records.slice(-last)
    const ok = rs.filter((r) => r.gateOk).map((r) => r.ms).sort((a, b) => a - b)
    const compared = rs.filter((r) => r.editRatio !== undefined)
    return {
      drafts: rs.length,
      inserted: rs.filter((r) => r.insertedAt).length,
      medianMsToSendable: ok.length ? ok[Math.floor((ok.length - 1) / 2)] : null,
      compared: compared.length,
      factEdits: compared.filter((r) => r.factEdit).length,
      avgEditRatio: compared.length ? compared.reduce((a, r) => a + (r.editRatio ?? 0), 0) / compared.length : null
    }
  }
}
