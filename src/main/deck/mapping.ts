import type { DataTable } from './data'
import type { FoundToken } from './pptx'
import { parseFormat } from './format'

export interface Guess {
  formula: string | null
  why: string
}

function col(cols: string[], re: RegExp, not?: RegExp): string | null {
  return cols.find((c) => re.test(c) && !(not && not.test(c))) ?? null
}

/** Column names for the usual business metrics, if the data has them. */
export function knownColumns(tables: DataTable[]): Record<'rev' | 'iap' | 'ad' | 'dau' | 'payers' | 'users', string | null> {
  const cols = tables.flatMap((t) => t.columns.filter((_, i) => i !== t.dateCol))
  const notPart = /iap|in.?app|内购|(^|_)ads?(_|$)|ad.?rev|广告/i
  return {
    rev: col(cols, /^total.?rev|^revenue$|总收入|营收|收入合计|^gmv$/i) ?? col(cols, /rev|收入|gmv/i, notPart),
    iap: col(cols, /iap|in.?app|内购/i),
    ad: col(cols, /(^|_)ads?(_|$)|^ad.?rev|广告/i),
    dau: col(cols, /dau|日活|daily.?active/i),
    payers: col(cols, /pay(ing)?.?users?|payers|付费用户|付费人数/i),
    users: col(cols, /^users?$|用户数|^mau$/i)
  }
}

const q = (c: string): string => (/^[\p{L}\p{N}_]+$/u.test(c) ? c : `[${c}]`)

/**
 * Turn a label like "内购收入 · 环比" or "日均 DAU" into a formula over the data's columns.
 * Returns null with a reason when nothing fits; the model or the user can fill those in.
 */
export function guessFormula(token: FoundToken, tables: DataTable[]): Guess {
  if (token.kind === 'days') return { formula: /对比|前|上/.test(token.context.slice(0, token.start)) ? 'days(@prev)' : 'days()', why: '周期天数' }
  const label = token.label
  const c = knownColumns(tables)
  const fmt = parseFormat(token.text)

  if (/同比|去年同期|yoy/i.test(label)) return { formula: null, why: '同比要去年同期的数据，这份数据里没有' }

  let base: string | null = null
  let what = ''
  const share = /占比|比例|份额|share|比重/i.test(label)
  if (/arpdau/i.test(label)) {
    if (c.rev && c.dau) {
      base = `sum(${q(c.rev)})/sum(${q(c.dau)})`
      what = `ARPDAU = ${c.rev} 合计 ÷ ${c.dau} 合计`
    }
  } else if (/arppu/i.test(label)) {
    if (c.rev && c.payers) {
      base = `sum(${q(c.rev)})/sum(${q(c.payers)})`
      what = `ARPPU = ${c.rev} 合计 ÷ ${c.payers} 合计`
    }
  } else if (share && /内购|iap/i.test(label)) {
    if (c.iap && c.rev) {
      base = `sum(${q(c.iap)})/sum(${q(c.rev)})`
      what = `内购占比 = ${c.iap} 合计 ÷ ${c.rev} 合计`
    }
  } else if (share && /广告|\bads?\b/i.test(label)) {
    if (c.ad && c.rev) {
      base = `sum(${q(c.ad)})/sum(${q(c.rev)})`
      what = `广告占比 = ${c.ad} 合计 ÷ ${c.rev} 合计`
    }
  } else if (/内购|iap/i.test(label)) {
    if (c.iap) {
      base = `sum(${q(c.iap)})`
      what = `${c.iap} 合计`
    }
  } else if (/广告|\bads?\b/i.test(label)) {
    if (c.ad) {
      base = `sum(${q(c.ad)})`
      what = `${c.ad} 合计`
    }
  } else if (/dau|日活/i.test(label)) {
    if (c.dau) {
      base = `avg(${q(c.dau)})`
      what = `${c.dau} 日均`
    }
  } else if (/总收入|营收|收入|revenue|gmv/i.test(label)) {
    if (c.rev) {
      base = /日均|平均/.test(label) ? `avg(${q(c.rev)})` : `sum(${q(c.rev)})`
      what = /日均|平均/.test(label) ? `${c.rev} 日均` : `${c.rev} 合计`
    }
  } else {
    // The label names a column outright.
    const all = tables.flatMap((t) => t.columns.filter((_, i) => i !== t.dateCol))
    const hit = all.find((x) => label.toLowerCase().includes(x.toLowerCase()))
    if (hit) {
      base = /日均|平均/.test(label) ? `avg(${q(hit)})` : `sum(${q(hit)})`
      what = `${hit} ${/日均|平均/.test(label) ? '日均' : '合计'}`
    }
  }
  if (!base) return { formula: null, why: '没找到对应的数据列' }

  const growth = /环比|较上期|比上期|vs|增长|下降|增幅|降幅|变化/i.test(label)
  const prev = !growth && /上期|前期|上周|上月|前一周|前一期/.test(label)
  if (growth) {
    if (fmt.unit === 'pp') return { formula: `change(${base})`, why: `${what}，本期减上期（百分点）` }
    return { formula: `growth(${base})`, why: `${what}，本期比上期` }
  }
  if (prev) return { formula: base.replace(/\(([^()@]+)\)/g, '($1@prev)'), why: `上期 ${what}` }
  return { formula: base, why: `本期 ${what}` }
}

/** Words that say which way a number moved. */
export const UP_WORDS = ['增长', '上升', '提升', '提高', '增加', '上涨', '回升']
export const DOWN_WORDS = ['下降', '下滑', '减少', '降低', '回落', '下跌']

/** The direction word just before a number in a sentence, if any ("环比增长 5.6%" → 增长). */
export function directionWord(context: string, start: number): { word: string; at: number; up: boolean } | null {
  const before = context.slice(Math.max(0, start - 8), start)
  let best: { word: string; at: number; up: boolean } | null = null
  for (const [list, up] of [[UP_WORDS, true], [DOWN_WORDS, false]] as const) {
    for (const w of list) {
      const i = before.lastIndexOf(w)
      if (i >= 0) {
        const at = Math.max(0, start - 8) + i
        if (!best || at > best.at) best = { word: w, at, up }
      }
    }
  }
  return best
}

export function flipWord(w: string): string {
  const i = UP_WORDS.indexOf(w)
  if (i >= 0) return DOWN_WORDS[Math.min(i, DOWN_WORDS.length - 1)]
  const j = DOWN_WORDS.indexOf(w)
  return j >= 0 ? UP_WORDS[Math.min(j, UP_WORDS.length - 1)] : w
}
