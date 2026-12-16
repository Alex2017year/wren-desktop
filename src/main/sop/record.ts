import type { Conversation, SopRecordItem } from '@shared/types'
import type { DeckSnapshot, DraftSnapshot, WorkEvent } from './worklog'

const BUDGET = 30000
const CAPS = [1200, 600, 300, 160]

function clock(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function trim(text: string, cap: number): string {
  const t = text.replace(/\s+\n/g, '\n').trim()
  return t.length > cap ? `${t.slice(0, cap)}…（后面省略）` : t
}

function inputSummary(input: unknown): string {
  if (input === null || input === undefined) return ''
  if (typeof input === 'string') return input
  try {
    const o = input as Record<string, unknown>
    // Common shapes first, so the record reads like steps and not like JSON.
    const keys = ['action', 'url', 'query', 'text', 'selector', 'command', 'path', 'tab']
    const parts = keys.filter((k) => typeof o[k] === 'string' || typeof o[k] === 'number').map((k) => `${k}=${String(o[k])}`)
    if (parts.length) return parts.join('，')
    return JSON.stringify(input)
  } catch {
    return String(input)
  }
}

interface Raw {
  at: number
  kind: SopRecordItem['kind']
  label: string
  text: string
}

function deckItems(d: DeckSnapshot, at: number): Raw[] {
  const out: Raw[] = []
  const data = d.data.map((x) => `${x.name}${x.removed ? '（你摘除了）' : ''}：列 ${x.columns.slice(0, 12).join('、')}`).join('；')
  const period = d.period ? `本期 ${d.period.from} 至 ${d.period.to}${d.period.prevFrom ? `，上期 ${d.period.prevFrom} 至 ${d.period.prevTo}` : ''}` : '周期未定'
  out.push({ at, kind: 'deck', label: `更新 PPT · ${d.pptxName}`, text: `更新《${d.pptxName}》的“${d.slideTitle}”页。数据：${data}。${period}。${d.sop ? `套用了 SOP「${d.sop}」。` : ''}` })
  const nums = d.slots.filter((s) => s.kind === 'number' && s.formula && s.formulaFrom !== 'text' && !s.kept)
  if (nums.length)
    out.push({
      at,
      kind: 'deck',
      label: `指标公式 · ${d.slideTitle}`,
      text: nums.map((s) => `${s.label}：${s.formula}（${s.oldText} → ${s.newText ?? '没算出'}）`).join('\n')
    })
  for (const s of d.slots) {
    if (s.formulaFrom === 'user') out.push({ at, kind: 'edit', label: `你改了公式 · ${s.label}`, text: `“${s.label}”你写的公式：${s.formula}` })
    else if (s.formulaFrom === 'text') out.push({ at, kind: 'edit', label: `你手填 · ${s.label}`, text: `“${s.label}”你手填为 ${s.newText}（原来是 ${s.oldText}），没有数据出处` })
    else if (s.kept) out.push({ at, kind: 'edit', label: `你保留原值 · ${s.label}`, text: `“${s.label}”你选择保留原来的 ${s.oldText}` })
  }
  if (d.issues.length) out.push({ at, kind: 'deck', label: '检查提示', text: d.issues.join('\n') })
  if (d.written) out.push({ at, kind: 'deck', label: '另存为', text: `另存为新文件 ${d.written}，原文件没动` })
  return out
}

function draftItems(d: DraftSnapshot, at: number): Raw[] {
  const out: Raw[] = []
  const src = d.sources.map((s) => `${s.id} ${s.label}：${s.excerpt}`).join('\n')
  out.push({
    at,
    kind: 'draft',
    label: `有据回复 · ${d.app} · ${d.chatTitle}`,
    text: `${d.instruction ? `你的要求：${d.instruction}\n` : ''}${d.followUpOnly ? '只追问缺的信息。\n' : ''}草稿：${d.draft}\n用到的出处：\n${src}`
  })
  for (const r of d.rejected) out.push({ at, kind: 'edit', label: '你退回了一句', text: `退回“${r.claim}”${r.note ? `，原因：${r.note}` : ''}` })
  if (d.inserted !== undefined && d.inserted.trim() !== d.draft.trim())
    out.push({ at, kind: 'edit', label: '你改过再插入', text: `草稿：${d.draft}\n你插入的是：${d.inserted}` })
  else if (d.inserted !== undefined) out.push({ at, kind: 'edit', label: '你原样插入', text: '草稿没改，直接插入了输入框' })
  return out
}

/**
 * Turns one conversation, plus the PPT updates and drafts made while it was open, into a
 * numbered record. A SOP may only cite these items; nothing else is read or sent.
 */
export function buildRecord(conv: Conversation, events: WorkEvent[]): SopRecordItem[] {
  const raw: Raw[] = []
  const calls = new Map<string, Raw>()
  for (const m of conv.messages) {
    for (const p of m.parts) {
      if (p.type === 'text' && p.text.trim()) {
        raw.push({ at: m.createdAt, kind: m.role === 'user' ? 'user' : 'assistant', label: m.role === 'user' ? `你 · ${clock(m.createdAt)}` : `Wren · ${clock(m.createdAt)}`, text: p.text })
      } else if (p.type === 'attachment') {
        raw.push({ at: m.createdAt, kind: 'user', label: `你 · 附件`, text: `附上了 ${p.attachment.label}` })
      } else if (p.type === 'tool_call') {
        const r: Raw = { at: m.createdAt, kind: 'tool', label: `工具 · ${p.name}`, text: inputSummary(p.input) }
        calls.set(p.id, r)
        raw.push(r)
      } else if (p.type === 'tool_result') {
        const r = calls.get(p.toolCallId)
        const txt = p.content
          .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
          .map((c) => c.text)
          .join(' ')
        const imgs = p.content.filter((c) => c.type === 'image').length
        const res = `${txt ? trim(txt, 400) : ''}${imgs ? `${txt ? '；' : ''}截图 ${imgs} 张` : ''}`
        if (r && res) r.text = `${r.text}\n结果：${res}`
      }
    }
  }
  for (const ev of events) raw.push(...(ev.kind === 'deck' ? deckItems(ev.deck, ev.at) : draftItems(ev.draft, ev.at)))
  raw.sort((a, b) => a.at - b.at)

  let cap = CAPS[0]
  for (const c of CAPS) {
    cap = c
    if (raw.reduce((n, r) => n + Math.min(r.text.length, c), 0) <= BUDGET) break
  }
  let kept = raw
  const size = (rs: Raw[]): number => rs.reduce((n, r) => n + Math.min(r.text.length, cap), 0)
  if (size(kept) > BUDGET) {
    // Keep how it started and how it ended; the middle is what's dropped.
    const head = raw.slice(0, 6)
    let tail: Raw[] = []
    for (let i = raw.length - 1; i >= 6; i--) {
      if (size([...head, raw[i], ...tail]) > BUDGET) break
      tail = [raw[i], ...tail]
    }
    kept = [...head, { at: 0, kind: 'assistant', label: '省略', text: `中间 ${raw.length - head.length - tail.length} 条记录太长，没放进来` }, ...tail]
  }
  return kept.map((r, i) => ({ id: `R${i + 1}`, kind: r.kind, label: r.label, text: trim(r.text, cap) }))
}
