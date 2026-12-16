import { randomUUID } from 'node:crypto'
import type {
  GroundedDraft,
  GroundedInsertOptions,
  GroundedRequest,
  ImSnapshot,
  KnowledgeHit,
  TargetCheck
} from '@shared/types'
import type { Provider } from '../agent/providers/types'
import { messageKey } from '../im/format'
import { gateEdited, runGate } from './gate'
import type { GroundedMetrics } from './metrics'
import { SYSTEM, buildSources, parseDraft, searchQuery, userPrompt } from './prompt'
import { checkTarget, targetOf } from './target'

/** What the service needs from the IM hub. */
export interface ImPort {
  snapshot(tabId?: string): Promise<ImSnapshot | null>
  inputText(tabId: string): Promise<string>
  insert(text: string, opts: { tabId?: string; replace?: boolean }): Promise<{ tabId: string; chatTitle: string }>
  activeTabId(): string | null
}

export interface KnowledgePort {
  search(query: string, k?: number): Promise<KnowledgeHit[]>
  enabled(): { name: string }[]
}

export interface GroundedDeps {
  im: ImPort
  knowledge: KnowledgePort
  provider: () => Provider
  metrics: GroundedMetrics
  style?: () => string
}

/** Thrown by insert when the user has to choose first; the UI shows `check` and asks. */
export class InsertBlocked extends Error {
  constructor(readonly check: TargetCheck) {
    super(check.text)
  }
}

/**
 * 有据回复: read the open chat and the approved folders, draft a reply where each statement
 * names its source, check the draft against fixed rules, and insert it only after checking that
 * the same chat is still open and the input box is still Wren's to fill. It never sends.
 */
export class GroundedService {
  private drafts = new Map<string, GroundedDraft>()
  /** What Wren last put into each tab's input box, and the outgoing messages there were then. */
  private lastInserted = new Map<string, { text: string; out: Set<string> }>()

  constructor(private deps: GroundedDeps) {}

  get(id: string): GroundedDraft | undefined {
    return this.drafts.get(id)
  }

  async generate(req: GroundedRequest, signal?: AbortSignal): Promise<GroundedDraft> {
    const started = Date.now()
    const prev = req.fromDraftId ? this.drafts.get(req.fromDraftId) : undefined
    const tabId = req.tabId ?? prev?.target.tabId ?? this.deps.im.activeTabId() ?? undefined
    const snap = await this.deps.im.snapshot(tabId)
    if (!snap) throw new Error('右侧还没有打开 IM。先在右侧打开 Slack、WhatsApp 等。')
    if (!snap.messages.length) throw new Error(snap.error || '还没读到这个会话的消息。先在右侧打开一个聊天。')

    // A regenerate of the same chat keeps the sources the user saw, so ids and removals still match.
    const sameChat = prev && prev.target.tabId === snap.tabId && prev.target.chatTitle === snap.chatTitle
    let sources
    if (sameChat) {
      // Keep the file sources the user saw, so their ids and removals still match; refresh the chat.
      sources = [...buildSources(snap, []), ...prev.sources.filter((s) => s.kind === 'file')]
    } else {
      const hits = this.deps.knowledge.enabled().length ? await this.deps.knowledge.search(searchQuery(snap, req.instruction), 6) : []
      sources = buildSources(snap, hits)
    }
    const removed = [...new Set([...(sameChat ? prev.removedSources : []), ...(req.removedSources ?? [])])].filter((id) => sources.some((s) => s.id === id))
    const followUpOnly = req.followUpOnly ?? (sameChat ? prev.followUpOnly : false)
    const full: GroundedRequest = { ...req, removedSources: removed, followUpOnly }

    const out = await this.deps.provider().runTurn({
      system: SYSTEM,
      history: [{ id: randomUUID(), role: 'user', createdAt: Date.now(), parts: [{ type: 'text', text: userPrompt(snap, sources, full, this.deps.style?.() ?? '') }] }],
      tools: [],
      computer: false,
      signal: signal ?? new AbortController().signal,
      onPartial: () => {}
    })
    const text = out.parts
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
    if (out.stopReason === 'refusal') throw new Error('模型拒绝了这次请求')
    const parsed = parseDraft(text)
    const gate = runGate({ ...parsed, sources, removed })
    const draft: GroundedDraft = {
      id: randomUUID(),
      target: targetOf(snap),
      draft: parsed.draft,
      claims: gate.claims,
      missing: parsed.missing,
      conflicts: parsed.conflicts,
      sources,
      folders: this.deps.knowledge.enabled().map((f) => f.name),
      gate: { ok: gate.ok, issues: gate.issues },
      createdAt: Date.now(),
      ms: Date.now() - started,
      removedSources: removed,
      followUpOnly
    }
    this.drafts.set(draft.id, draft)
    if (this.drafts.size > 50) this.drafts.delete(this.drafts.keys().next().value!)
    this.deps.metrics.drafted({ id: draft.id, app: snap.app, createdAt: draft.createdAt, ms: draft.ms, gateOk: gate.ok })
    return draft
  }

  /** Re-run the rules on text the user edited by hand in the draft box. */
  recheck(id: string, text: string): GroundedDraft['gate'] {
    const d = this.need(id)
    const r = text.trim() === d.draft.trim() ? { ok: d.gate.ok, issues: d.gate.issues } : gateEdited(text, d.sources, d.removedSources, d.conflicts)
    return { ok: r.ok, issues: r.issues }
  }

  private need(id: string): GroundedDraft {
    const d = this.drafts.get(id)
    if (!d) throw new Error('这份草稿已经过期，重新生成一份')
    return d
  }

  /** Read the page again and say whether the draft can still go into this chat. */
  async check(id: string): Promise<TargetCheck> {
    const d = this.need(id)
    const snap = await this.deps.im.snapshot(d.target.tabId)
    const input = snap ? await this.deps.im.inputText(d.target.tabId).catch(() => '') : ''
    return checkTarget(d.target, snap, input, this.lastInserted.get(d.target.tabId)?.text ?? '')
  }

  /**
   * Insert into the input box, never send. Checks the target again first, every time: a switched
   * chat is always refused; new messages and text the user typed need an explicit choice.
   */
  async insert(id: string, text: string, opts: GroundedInsertOptions = {}): Promise<TargetCheck> {
    const d = this.need(id)
    const body = text.trim()
    if (!body) throw new Error('草稿是空的')
    const gate = this.recheck(id, body)
    if (!gate.ok) throw new Error(`草稿没过规则检查：${gate.issues.find((x) => x.level === 'block')?.text ?? ''}`)

    const check = await this.check(id)
    if (check.status === 'gone' || check.status === 'switched') throw new InsertBlocked(check)
    if (check.status === 'new-messages' && !opts.allowNewMessages) throw new InsertBlocked(check)
    const ours = this.lastInserted.get(d.target.tabId)?.text ?? ''
    const typed = check.inputText.trim() && check.inputText.trim() !== ours.trim()
    if (typed && !opts.mode) throw new InsertBlocked({ ...check, status: 'taken-over', text: '输入框里有你自己打的字。要替换、接在后面，还是先不插入？' })

    // Wren's own earlier insert, untouched, is replaced; the user's own text only when they chose to.
    const replace = typed ? opts.mode === 'replace' : !!check.inputText.trim()
    const final = typed && opts.mode === 'append' ? `\n${body}` : body
    await this.deps.im.insert(final, { tabId: d.target.tabId, replace })
    const now = await this.deps.im.inputText(d.target.tabId).catch(() => body)
    const snap = await this.deps.im.snapshot(d.target.tabId)
    const outgoing = (snap?.messages ?? []).filter((m) => m.direction === 'out').map(messageKey)
    this.lastInserted.set(d.target.tabId, { text: now || body, out: new Set(outgoing) })
    this.deps.metrics.inserted(d.id, d.target.tabId, d.target.chatTitle, body, outgoing)
    return { ...check, status: 'ok', inputText: now, text: '已放进输入框，没有发送。' }
  }

  /** Every chat read goes here so the metrics can spot the sent version of an inserted draft. */
  observe(snap: ImSnapshot): void {
    const outgoing = snap.messages.filter((m) => m.direction === 'out').map((m) => ({ key: messageKey(m), text: m.text }))
    this.deps.metrics.observe(snap.tabId, snap.chatTitle, outgoing)
    // Once the user sends something new, the input box is theirs again and nothing in it is ours.
    const ours = this.lastInserted.get(snap.tabId)
    if (ours && outgoing.some((m) => !ours.out.has(m.key))) this.lastInserted.delete(snap.tabId)
  }
}
