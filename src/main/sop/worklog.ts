import type { DeckAnalysis, DeckWriteResult, GroundedDraft } from '@shared/types'

/** What one PPT update looked like when the user last touched it. */
export interface DeckSnapshot {
  pptxName: string
  slideTitle: string
  data: { name: string; columns: string[]; removed: boolean }[]
  period: { from: string; to: string; prevFrom?: string; prevTo?: string } | null
  slots: {
    label: string
    kind: string
    oldText: string
    newText: string | null
    formula: string | null
    formulaFrom: string | null
    kept: boolean
    status: string
  }[]
  issues: string[]
  sop?: string
  written?: string
}

/** One 有据回复 draft, and what the user did with it. */
export interface DraftSnapshot {
  chatTitle: string
  app: string
  instruction?: string
  draft: string
  sources: { id: string; label: string; excerpt: string }[]
  rejected: { claim: string; note: string }[]
  followUpOnly: boolean
  inserted?: string
}

export type WorkEvent =
  | { kind: 'deck'; key: string; at: number; deck: DeckSnapshot }
  | { kind: 'draft'; key: string; at: number; draft: DraftSnapshot }

export interface WorkLogStore {
  read(): Promise<Record<string, WorkEvent[]> | undefined>
  write(data: Record<string, WorkEvent[]>): Promise<void>
}

const MAX_PER_CONV = 30
const MAX_CONVS = 200

export function deckSnapshot(a: DeckAnalysis, written?: DeckWriteResult): DeckSnapshot {
  return {
    pptxName: a.pptxName,
    slideTitle: a.slideTitle,
    data: a.data.map((d) => ({ name: d.name, columns: d.columns.slice(0, 40), removed: d.removed })),
    period: a.period,
    slots: a.slots.map((s) => ({
      label: s.label,
      kind: s.kind,
      oldText: s.oldText,
      newText: s.newText,
      formula: s.formula,
      formulaFrom: s.formulaFrom,
      kept: s.kept,
      status: s.status
    })),
    issues: [...a.issues, ...a.slots.flatMap((s) => s.issues)].map((i) => i.text).slice(0, 12),
    sop: a.sop?.title,
    written: written?.name
  }
}

export function draftSnapshot(d: GroundedDraft, req?: { instruction?: string; rejected?: { claim: string; note: string }[] }): DraftSnapshot {
  return {
    chatTitle: d.target.chatTitle,
    app: d.target.app,
    instruction: req?.instruction?.trim() || undefined,
    draft: d.draft,
    sources: d.sources.filter((s) => !d.removedSources.includes(s.id)).map((s) => ({ id: s.id, label: s.label, excerpt: s.excerpt.slice(0, 300) })),
    rejected: (req?.rejected ?? []).slice(0, 10),
    followUpOnly: d.followUpOnly
  }
}

/**
 * Which PPT updates and 有据回复 drafts happened while each conversation was open. It is the
 * only work outside the chat itself that "总结成 SOP" reads, and it stays on this Mac.
 */
export class WorkLog {
  private data: Record<string, WorkEvent[]> = {}
  private saving: Promise<void> = Promise.resolve()

  constructor(private store: WorkLogStore) {}

  async init(): Promise<void> {
    this.data = (await this.store.read()) ?? {}
  }

  events(convId: string): WorkEvent[] {
    return [...(this.data[convId] ?? [])].sort((a, b) => a.at - b.at)
  }

  /** Adds an event, or replaces the one with the same key (a later state of the same work). */
  record(convId: string | null | undefined, ev: WorkEvent): void {
    if (!convId) return
    const list = (this.data[convId] ?? []).filter((e) => e.key !== ev.key)
    list.push(ev)
    this.data[convId] = list.slice(-MAX_PER_CONV)
    const ids = Object.keys(this.data)
    if (ids.length > MAX_CONVS) {
      const oldest = ids.map((id) => [id, Math.max(...this.data[id].map((e) => e.at))] as const).sort((a, b) => a[1] - b[1])
      for (const [id] of oldest.slice(0, ids.length - MAX_CONVS)) delete this.data[id]
    }
    this.persist()
  }

  /** Updates the last event with this key, if there is one. */
  patch(convId: string | null | undefined, key: string, fn: (ev: WorkEvent) => void): void {
    if (!convId) return
    const ev = this.data[convId]?.find((e) => e.key === key)
    if (!ev) return
    fn(ev)
    ev.at = Date.now()
    this.persist()
  }

  /** Which conversation, if any, holds an event with this key. */
  owner(key: string): string | undefined {
    return Object.keys(this.data).find((id) => this.data[id].some((e) => e.key === key))
  }

  forget(convId: string): void {
    if (!(convId in this.data)) return
    delete this.data[convId]
    this.persist()
  }

  private persist(): void {
    const snap = JSON.parse(JSON.stringify(this.data)) as Record<string, WorkEvent[]>
    this.saving = this.saving.then(() => this.store.write(snap)).catch(() => {})
  }

  flush(): Promise<void> {
    return this.saving
  }
}
