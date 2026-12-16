import type { GateIssue, GroundedClaim, GroundedConflict, GroundedMissing, GroundedSource } from '@shared/types'

/**
 * The rules a draft has to pass before Wren lets you insert it. They run on the model's answer
 * without another model call, so they can be tested and they behave the same every time.
 *
 *  cite       every claim cites at least one source that exists and wasn't removed
 *  figure     every number, amount or date in the draft appears in one of the sources
 *  authority  price, refund and promised dates come from a knowledge file, not only from the chat
 *  conflict   when two sources disagree, the draft doesn't state either side as fact
 *  missing    missing facts are listed; a warning, the draft should ask for them
 */

const FULLWIDTH = /[０-９]/g
export function normalize(s: string): string {
  return s
    .replace(FULLWIDTH, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Numbers in the text: amounts, percentages, dates, times, counts. Phone-like runs count as one. */
export function figures(text: string): string[] {
  const out = new Set<string>()
  for (const m of normalize(text).matchAll(/\d+(?:\.\d+)?/g)) {
    const n = m[0].replace(/^0+(?=\d)/, '').replace(/\.0+$/, '')
    out.add(n)
  }
  return [...out]
}

const PRICE = /价格|报价|价钱|多少钱|费用|收费|单价|总价|折扣|优惠|打折|运费|[￥¥$]|\d\s*(元|块|美元|万)|price|cost|fee|discount|\busd\b|\brmb\b/i
const REFUND = /退款|退货|退钱|退费|赔偿|补偿|返还|refund|return policy|reimburs|compensat/i
/** A date or deadline being promised, not just a mention of shipping. */
const PROMISE_DATE = new RegExp(
  [
    '\\d+\\s*(个)?\\s*(工作日|天|日|周|星期|小时|个月)\\s*(内|之内|以内|前|后)',
    '\\d+\\s*(月|/|-)\\s*\\d+\\s*(日|号)?',
    '\\d+\\s*号',
    '(今天|明天|后天|下周|本周|这周|月底|周[一二三四五六日天]|礼拜[一二三四五六日天]).{0,8}(发货|到货|送达|发出|寄出|交付|交货|完成|上线|给你|到)',
    '保证|承诺|最晚|最迟|截止',
    'deadline|\\beta\\b|within \\d+ (days?|hours?|weeks?)|by (mon|tue|wed|thu|fri|sat|sun)'
  ].join('|'),
  'i'
)
/** Words that make a price or refund sentence a statement of fact rather than "let me check". */
const DECISIVE = /可以退|能退|不能退|不可以退|不支持|支持退|全额|免费|包邮|不收|退还|会退|已退|已经退|不退|无理由|可退|不变|一样|没有变|free|full refund|no charge|non-refundable|refundable/i

export type AuthorityTopic = 'price' | 'refund' | 'date'
export function authorityTopics(text: string): AuthorityTopic[] {
  const t: AuthorityTopic[] = []
  const stated = figures(text).length > 0 || DECISIVE.test(text)
  if (PRICE.test(text) && stated) t.push('price')
  if (REFUND.test(text) && stated) t.push('refund')
  if (PROMISE_DATE.test(text)) t.push('date')
  return t
}
const TOPIC_NAME: Record<AuthorityTopic, string> = { price: '价格', refund: '退款', date: '承诺日期' }

/** A sentence that asks rather than states. */
export function isQuestion(text: string): boolean {
  const t = text.trim()
  return /[?？]\s*$/.test(t) || /^(请问|麻烦(你|您)?(确认|告诉)|能否|可否|可以告诉|方便(告诉|说)|想确认)/.test(t) || /(吗|呢)[。.]?$/.test(t)
}

export function sentences(text: string): string[] {
  return text
    .split(/(?<=[。！？!?；;\n])|(?<=\.)\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function bigrams(s: string): Set<string> {
  const t = normalize(s).replace(/[\s，,。.！!？?：:；;“”"'、()（）[\]]/g, '')
  const out = new Set<string>()
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2))
  if (t.length === 1) out.add(t)
  return out
}

/** How much of `a` is covered by `b`, 0..1 (bigram overlap). */
export function overlap(a: string, b: string): number {
  const A = bigrams(a)
  if (!A.size) return 0
  const B = bigrams(b)
  let n = 0
  for (const x of A) if (B.has(x)) n++
  return n / A.size
}

/**
 * For a claim about price, refund or a date: a file source that backs its numbers and another
 * file source on the same subject whose numbers are different. Returns both ids, or null.
 */
export function numberClash(claim: string, cited: string[], live: GroundedSource[]): string[] | null {
  const nums = figures(claim)
  if (!nums.length || !authorityTopics(claim).length) return null
  const words = claim.replace(/\d+(?:\.\d+)?/g, '')
  const related = live.filter((s) => s.kind === 'file' && overlap(words, s.excerpt) >= 0.3)
  const has = (s: GroundedSource): string[] => figures(s.excerpt)
  const backing = related.find((s) => cited.includes(s.id) && nums.every((n) => has(s).includes(n)))
  if (!backing) return null
  const other = related.find((s) => s.id !== backing.id && has(s).length > 0 && !nums.some((n) => has(s).includes(n)) && authorityTopics(s.excerpt).some((t) => authorityTopics(claim).includes(t)))
  return other ? [backing.id, other.id] : null
}

export interface GateInput {
  draft: string
  claims: { text: string; sources: string[] }[]
  missing: GroundedMissing[]
  conflicts: GroundedConflict[]
  sources: GroundedSource[]
  removed: string[]
}

export interface GateResult {
  ok: boolean
  issues: GateIssue[]
  claims: GroundedClaim[]
}

export function runGate(input: GateInput): GateResult {
  const removed = new Set(input.removed)
  const live = new Map(input.sources.filter((s) => !removed.has(s.id)).map((s) => [s.id, s]))
  const issues: GateIssue[] = []
  const conflictIds = new Set(input.conflicts.flatMap((c) => c.sources))

  const claims: GroundedClaim[] = input.claims.map((c, i) => {
    const claimIssues: string[] = []
    let status: GroundedClaim['status'] = 'ok'
    const valid = c.sources.filter((id) => live.has(id))
    const question = isQuestion(c.text)

    // cite
    if (!valid.length && !question) {
      status = 'unsupported'
      const hasFigure = figures(c.text).length > 0
      const text = c.sources.some((id) => removed.has(id)) ? '依据的来源已被摘除' : '没有可用的来源'
      claimIssues.push(text)
      issues.push({ rule: 'cite', level: hasFigure ? 'block' : 'warn', text: `第 ${i + 1} 句${text}`, claim: i })
      if (hasFigure) status = 'blocked'
    }
    // authority
    if (!question) {
      const topics = authorityTopics(c.text)
      const fromFile = valid.some((id) => live.get(id)?.kind === 'file')
      if (topics.length && !fromFile) {
        const names = topics.map((t) => TOPIC_NAME[t]).join('、')
        claimIssues.push(`${names}需要知识源里的依据，聊天记录不算`)
        issues.push({ rule: 'authority', level: 'block', text: `第 ${i + 1} 句讲了${names}，但没有知识源依据`, claim: i })
        status = 'blocked'
      }
    }
    // conflict found here even when the model didn't report it: another approved file talks
    // about the same thing with different numbers.
    if (!question && status !== 'blocked') {
      const clash = numberClash(c.text, valid, [...live.values()])
      if (clash) {
        claimIssues.push(`${clash.join('、')} 对这件事说法不一样`)
        issues.push({ rule: 'conflict', level: 'block', text: `第 ${i + 1} 句：${clash.join(' 和 ')} 数字不一样，先确认或摘除一个来源`, claim: i })
        status = 'blocked'
      }
    }
    // conflict
    if (!question && valid.some((id) => conflictIds.has(id))) {
      claimIssues.push('依据的来源互相矛盾')
      issues.push({ rule: 'conflict', level: 'block', text: `第 ${i + 1} 句用了互相矛盾的来源`, claim: i })
      status = 'blocked'
    }
    return { text: c.text, sources: c.sources, status, issues: claimIssues }
  })

  // figure: across the whole draft, whatever the claims say.
  const known = new Set([...live.values()].flatMap((s) => figures(`${s.excerpt}`)))
  const unknown = figures(input.draft).filter((f) => !known.has(f))
  if (unknown.length)
    issues.push({ rule: 'figure', level: 'block', text: `草稿里的 ${unknown.join('、')} 在来源里找不到` })

  // Sentences of the draft that state price, refund or a date but no claim with a file source covers.
  const fileClaims = claims.filter((c) => c.sources.some((id) => live.get(id)?.kind === 'file'))
  for (const s of sentences(input.draft)) {
    if (isQuestion(s)) continue
    const topics = authorityTopics(s)
    if (!topics.length) continue
    // A claim backed by a file covers the sentence; if that claim broke another rule, it's reported there.
    const covered = fileClaims.some((c) => Math.max(overlap(s, c.text), overlap(c.text, s)) >= 0.5)
    if (!covered && !issues.some((x) => x.rule === 'authority' && x.claim !== undefined && overlap(s, claims[x.claim].text) >= 0.5)) {
      const names = topics.map((t) => TOPIC_NAME[t]).join('、')
      issues.push({ rule: 'authority', level: 'block', text: `「${s.slice(0, 24)}」讲了${names}，但没有知识源依据` })
    }
  }

  // conflict: a figure that only one side of a disagreement has.
  for (const c of input.conflicts) {
    const sides = c.sources.map((id) => new Set(figures(live.get(id)?.excerpt ?? '')))
    let blocked = false
    for (const s of sentences(input.draft)) {
      if (isQuestion(s)) continue
      const oneSided = figures(s).filter((f) => sides.some((x) => x.has(f)) && !sides.every((x) => x.has(f)))
      if (oneSided.length) {
        issues.push({ rule: 'conflict', level: 'block', text: `「${c.topic}」两个来源说法不一样，草稿却写了 ${oneSided.join('、')}` })
        blocked = true
        break
      }
    }
    if (!blocked) issues.push({ rule: 'conflict', level: 'warn', text: `「${c.topic}」来源说法不一样${c.note ? `：${c.note}` : ''}` })
  }

  if (input.missing.length) issues.push({ rule: 'missing', level: 'warn', text: `缺 ${input.missing.length} 项信息，草稿应该先问清楚` })

  const dedup = issues.filter((x, i) => issues.findIndex((y) => y.rule === x.rule && y.text === x.text) === i)
  return { ok: !dedup.some((x) => x.level === 'block'), issues: dedup, claims }
}

/** Check text the user edited by hand: only the rules that don't need claims. */
export function gateEdited(text: string, sources: GroundedSource[], removed: string[], conflicts: GroundedConflict[]): GateResult {
  const disputed = new Set(conflicts.flatMap((c) => c.sources))
  const usable = sources.filter((s) => !removed.includes(s.id) && !disputed.has(s.id))
  const fileIds = usable.filter((s) => s.kind === 'file').map((s) => s.id)
  // Treat each sentence as a claim backed by the undisputed file sources, so the authority rule
  // only fires when there is no such source at all; the figure and conflict checks still read
  // every number in the text.
  const claims = sentences(text).map((s) => ({ text: s, sources: fileIds.length ? fileIds : usable.map((x) => x.id) }))
  const r = runGate({ draft: text, claims, missing: [], conflicts, sources, removed })
  return { ...r, claims: [] }
}
