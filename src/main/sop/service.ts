import { randomUUID } from 'node:crypto'
import type { Conversation, ConversationSummary, SopDeckRecipe, SopDraft, SopDraftEdit, SopEntry, SopItem, SopSection, SopSimilar } from '@shared/types'

export type { SopDraftEdit }
import type { Provider } from '../agent/providers/types'
import type { SopLibrary } from './library'
import { similarity } from './match'
import { SECTIONS, SECTION_NAMES, SOP_SYSTEM, checkItem, parseSop, sopPrompt } from './prompt'
import { buildRecord } from './record'
import type { WorkLog } from './worklog'

export interface ConversationPort {
  get(id: string): Promise<Conversation | undefined>
  list(): Promise<ConversationSummary[]>
}

export interface SopDeps {
  provider: () => Provider
  worklog: WorkLog
  library: SopLibrary
  conversations: ConversationPort
}


const SIMILAR_MIN = 0.45

function firstUserText(c: Conversation): string {
  for (const m of c.messages) {
    if (m.role !== 'user') continue
    const t = m.parts
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
      .trim()
    if (t) return t.slice(0, 600)
  }
  return ''
}

function hasReply(c: Conversation): boolean {
  return c.messages.some((m) => m.role === 'assistant' && m.parts.some((p) => p.type === 'text' && p.text.trim()))
}

/** The formulas the user settled on in this conversation's PPT updates, newest per slide. */
export function deckRecipes(events: ReturnType<WorkLog['events']>): SopDeckRecipe[] {
  const bySlide = new Map<string, SopDeckRecipe>()
  for (const ev of events) {
    if (ev.kind !== 'deck') continue
    const d = ev.deck
    const formulas = d.slots
      .filter((s) => s.kind === 'number' && s.formula && !s.kept && s.formulaFrom !== 'text')
      .map((s) => ({ label: s.label, formula: s.formula! }))
    const kept = d.slots.filter((s) => s.kind === 'number' && s.kept).map((s) => s.label)
    if (!formulas.length && !kept.length) continue
    bySlide.set(d.slideTitle, { slideTitle: d.slideTitle, pptxName: d.pptxName, formulas, kept })
  }
  return [...bySlide.values()]
}

/**
 * 总结成 SOP: read one conversation's record, ask the model for a SOP where every item cites the
 * record, check each item without another model call, and save only when the user says so.
 */
export class SopService {
  private drafts = new Map<string, SopDraft>()
  private firstTexts = new Map<string, { at: number; text: string; replied: boolean }>()

  constructor(private deps: SopDeps) {}

  get(id: string): SopDraft | undefined {
    return this.drafts.get(id)
  }

  async summarize(convId: string, hint = '', signal?: AbortSignal): Promise<SopDraft> {
    const started = Date.now()
    const conv = await this.deps.conversations.get(convId)
    if (!conv) throw new Error('找不到这段对话')
    const events = this.deps.worklog.events(convId)
    const record = buildRecord(conv, events)
    if (!record.some((r) => r.kind === 'user') || record.length < 2) throw new Error('这段对话还没有可以总结的内容。先把这件事做完再总结。')
    const out = await this.deps.provider().runTurn({
      system: SOP_SYSTEM,
      history: [{ id: randomUUID(), role: 'user', createdAt: Date.now(), parts: [{ type: 'text', text: sopPrompt(record, conv.title, hint.trim().slice(0, 300)) }] }],
      tools: [],
      computer: false,
      signal: signal ?? new AbortController().signal,
      onPartial: () => {}
    })
    if (out.stopReason === 'refusal') throw new Error('模型拒绝了这次请求')
    const text = out.parts
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
    const parsed = parseSop(text)
    const mk = (section: SopSection, list: { text: string; refs: string[] }[]): SopItem[] =>
      list.map((x, i) => ({ id: `${section}-${i + 1}`, text: x.text, refs: x.refs, status: 'ok', issues: [] }))
    const draft: SopDraft = {
      id: randomUUID(),
      convId,
      convTitle: conv.title,
      title: parsed.title,
      goal: parsed.goal,
      triggers: parsed.triggers,
      inputs: mk('inputs', parsed.inputs),
      steps: mk('steps', parsed.steps),
      checks: mk('checks', parsed.checks),
      pitfalls: mk('pitfalls', parsed.pitfalls),
      record,
      deck: deckRecipes(events),
      gate: { ok: true, issues: [] },
      createdAt: Date.now(),
      ms: Date.now() - started
    }
    this.validate(draft)
    this.drafts.set(draft.id, draft)
    if (this.drafts.size > 20) this.drafts.delete(this.drafts.keys().next().value!)
    return draft
  }

  /** Applies the user's edits to a stored draft and checks it again. */
  recheck(id: string, edit: SopDraftEdit): SopDraft {
    const base = this.drafts.get(id)
    if (!base) throw new Error('这份草稿已经过期，重新总结一次')
    const clean = (items: SopItem[], section: SopSection): SopItem[] =>
      (Array.isArray(items) ? items : [])
        .map((it, i) => ({
          id: typeof it.id === 'string' && it.id ? it.id : `${section}-new-${i + 1}`,
          text: String(it.text ?? '').trim().slice(0, 600),
          refs: Array.isArray(it.refs) ? it.refs.filter((r) => typeof r === 'string') : [],
          mine: !!it.mine,
          status: 'ok' as const,
          issues: []
        }))
        .filter((it) => it.text)
        .slice(0, 30)
    // Recipes can only be narrowed: a recipe or formula the user removes goes, nothing new comes in.
    const allowed = new Map(base.deck.map((r) => [r.slideTitle, r]))
    const deck = (Array.isArray(edit.deck) ? edit.deck : [])
      .filter((r) => allowed.has(r.slideTitle))
      .map((r) => {
        const orig = allowed.get(r.slideTitle)!
        const keep = new Set((r.formulas ?? []).map((f) => f.label))
        const kept = new Set(r.kept ?? [])
        return { ...orig, formulas: orig.formulas.filter((f) => keep.has(f.label)), kept: orig.kept.filter((k) => kept.has(k)) }
      })
      .filter((r) => r.formulas.length || r.kept.length)
    const next: SopDraft = {
      ...base,
      title: String(edit.title ?? '').trim().slice(0, 60) || base.title,
      goal: String(edit.goal ?? '').trim().slice(0, 200),
      triggers: (Array.isArray(edit.triggers) ? edit.triggers : []).map((t) => String(t).trim()).filter(Boolean).slice(0, 8),
      inputs: clean(edit.inputs, 'inputs'),
      steps: clean(edit.steps, 'steps'),
      checks: clean(edit.checks, 'checks'),
      pitfalls: clean(edit.pitfalls, 'pitfalls'),
      deck
    }
    this.validate(next)
    this.drafts.set(id, next)
    return next
  }

  async save(id: string, edit: SopDraftEdit, replaceId?: string): Promise<SopEntry> {
    const d = this.recheck(id, edit)
    if (!d.gate.ok) throw new Error(`还有 ${d.gate.issues.length} 处没过检查：${d.gate.issues[0]}`)
    return this.deps.library.save(d, replaceId)
  }

  private validate(d: SopDraft): void {
    const issues: string[] = []
    for (const section of SECTIONS) {
      d[section].forEach((it, i) => {
        const r = checkItem(it, d.record)
        it.status = r.status
        it.issues = r.issues
        if (r.status !== 'ok') issues.push(`${SECTION_NAMES[section]}第 ${i + 1} 条：${r.issues.join('；')}`)
      })
    }
    if (!d.steps.length) issues.push('至少要有一个步骤')
    if (!d.title.trim()) issues.push('还没有标题')
    d.gate = { ok: issues.length === 0, issues }
  }

  /**
   * A past conversation that started like this one, when no saved SOP covers it yet. Only a
   * suggestion for the UI; nothing is saved.
   */
  async similar(convId: string): Promise<SopSimilar | null> {
    const conv = await this.deps.conversations.get(convId)
    if (!conv || !hasReply(conv)) return null
    const text = firstUserText(conv)
    if (text.length < 4) return null
    if ((await this.deps.library.match(text, 1)).length) return null
    let best: SopSimilar | null = null
    let bestScore = SIMILAR_MIN
    for (const s of (await this.deps.conversations.list()).filter((x) => x.id !== convId).slice(0, 80)) {
      let f = this.firstTexts.get(s.id)
      if (!f || f.at !== s.updatedAt) {
        const c = await this.deps.conversations.get(s.id)
        if (!c) continue
        f = { at: s.updatedAt, text: firstUserText(c), replied: hasReply(c) }
        this.firstTexts.set(s.id, f)
      }
      if (!f.replied || !f.text) continue
      const score = similarity(text, f.text)
      if (score >= bestScore) {
        bestScore = score
        best = { convId: s.id, title: s.title }
      }
    }
    return best
  }
}
