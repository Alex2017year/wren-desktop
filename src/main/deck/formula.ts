import { addDays, dayDiff, type DataTable, type Period } from './data'

/**
 * A small formula language, so every new number on a slide can be traced to data:
 *   sum(Total_Revenue)                         本期合计
 *   avg(DAU@prev)                              上期日均
 *   sum(IAP_Revenue)/sum(Total_Revenue)        占比
 *   growth(sum(Total_Revenue))                 环比 = 本期/上期 - 1
 *   change(sum(IAP_Revenue)/sum(Total_Revenue)) 本期减上期（百分点）
 *   days() / days(@prev)                       周期天数
 * Functions: sum avg min max first last count days growth change. Columns with spaces go in [brackets].
 */
export type Node =
  | { t: 'num'; v: number }
  | { t: 'agg'; fn: string; col: string; prev: boolean }
  | { t: 'days'; prev: boolean }
  | { t: 'cmp'; fn: 'growth' | 'change'; arg: Node }
  | { t: 'neg'; arg: Node }
  | { t: 'bin'; op: '+' | '-' | '*' | '/'; a: Node; b: Node }

const AGG = new Set(['sum', 'avg', 'mean', 'min', 'max', 'first', 'last', 'count'])

export function parseFormula(src: string): Node {
  const s = src.trim()
  let i = 0
  const ws = (): void => {
    while (i < s.length && /\s/.test(s[i])) i++
  }
  const fail = (msg: string): never => {
    throw new Error(`公式写法不对：${msg}`)
  }
  const ident = (): string => {
    ws()
    if (s[i] === '[') {
      const j = s.indexOf(']', i)
      if (j < 0) fail('缺少 ]')
      const name = s.slice(i + 1, j).trim()
      i = j + 1
      return name
    }
    const m = s.slice(i).match(/^[\p{L}\p{N}_.%-]+/u)
    if (!m) fail(`第 ${i + 1} 个字符`)
    i += m![0].length
    return m![0]
  }
  const primary = (): Node => {
    ws()
    if (s[i] === '(') {
      i++
      const n = expr()
      ws()
      if (s[i] !== ')') fail('括号没配对')
      i++
      return n
    }
    const num = s.slice(i).match(/^\d+(?:\.\d+)?/)
    if (num) {
      i += num[0].length
      return { t: 'num', v: Number(num[0]) }
    }
    const fn = s.slice(i).match(/^([a-z]+)\s*\(/i)
    if (!fn) fail(`看不懂第 ${i + 1} 个字符开始的部分`)
    const name = fn![1].toLowerCase()
    i += fn![0].length
    let node: Node
    if (name === 'days') {
      ws()
      let prev = false
      if (s.startsWith('@prev', i)) {
        prev = true
        i += 5
      }
      node = { t: 'days', prev }
    } else if (name === 'growth' || name === 'change') {
      node = { t: 'cmp', fn: name, arg: expr() }
    } else if (AGG.has(name)) {
      const col = ident()
      ws()
      let prev = false
      if (s.startsWith('@prev', i)) {
        prev = true
        i += 5
      }
      node = { t: 'agg', fn: name === 'mean' ? 'avg' : name, col, prev }
    } else return fail(`没有 ${name} 这个函数`)
    ws()
    if (s[i] !== ')') fail('括号没配对')
    i++
    return node
  }
  const unary = (): Node => {
    ws()
    if (s[i] === '-') {
      i++
      return { t: 'neg', arg: unary() }
    }
    return primary()
  }
  const term = (): Node => {
    let a = unary()
    for (;;) {
      ws()
      const op = s[i]
      if (op !== '*' && op !== '/') return a
      i++
      a = { t: 'bin', op, a, b: unary() }
    }
  }
  const expr = (): Node => {
    let a = term()
    for (;;) {
      ws()
      const op = s[i]
      if (op !== '+' && op !== '-') return a
      i++
      a = { t: 'bin', op, a, b: term() }
    }
  }
  if (!s) fail('是空的')
  const n = expr()
  ws()
  if (i < s.length) fail(`第 ${i + 1} 个字符多余`)
  return n
}

/** Swap every column reference to its previous-period version (for growth/change). */
function toPrev(n: Node): Node {
  switch (n.t) {
    case 'agg':
      return { ...n, prev: true }
    case 'days':
      return { ...n, prev: true }
    case 'neg':
      return { t: 'neg', arg: toPrev(n.arg) }
    case 'bin':
      return { ...n, a: toPrev(n.a), b: toPrev(n.b) }
    case 'cmp':
      return n
    default:
      return n
  }
}

export function columnsOf(n: Node): string[] {
  switch (n.t) {
    case 'agg':
      return [n.col]
    case 'neg':
      return columnsOf(n.arg)
    case 'cmp':
      return columnsOf(n.arg)
    case 'bin':
      return [...columnsOf(n.a), ...columnsOf(n.b)]
    default:
      return []
  }
}

export function usesPrev(n: Node): boolean {
  switch (n.t) {
    case 'agg':
    case 'days':
      return n.prev
    case 'cmp':
      return true
    case 'neg':
      return usesPrev(n.arg)
    case 'bin':
      return usesPrev(n.a) || usesPrev(n.b)
    default:
      return false
  }
}

/** Is the result a ratio (share, rate, per-user) rather than a count or an amount? */
export function isRatio(n: Node): boolean {
  if (n.t === 'cmp') return true
  if (n.t === 'bin' && n.op === '/') return true
  if (n.t === 'neg') return isRatio(n.arg)
  return false
}

export interface UsedSource {
  file: string
  path: string
  column: string
  fn: string
  period: 'cur' | 'prev'
  from: string
  to: string
  rows: number
  value: number
}

export interface Missing {
  file: string
  column: string
  period: 'cur' | 'prev'
  dates: string[]
  /** Rows in range but with no value for this column. */
  empty: number
  noRows: boolean
}

export interface EvalResult {
  value: number | null
  sources: UsedSource[]
  missing: Missing[]
  error?: string
}

export function findColumn(tables: DataTable[], name: string): { table: DataTable; col: number } | null {
  const want = name.trim().toLowerCase()
  for (const table of tables) {
    const col = table.columns.findIndex((c) => c.toLowerCase() === want)
    if (col >= 0) return { table, col }
  }
  return null
}

function rangeDates(from: string, to: string): string[] {
  const out: string[] = []
  for (let d = from; d <= to && out.length < 4000; d = addDays(d, 1)) out.push(d)
  return out
}

export function evaluate(node: Node, tables: DataTable[], period: Period): EvalResult {
  const sources: UsedSource[] = []
  const missing: Missing[] = []
  const run = (n: Node): number | null => {
    switch (n.t) {
      case 'num':
        return n.v
      case 'days': {
        if (n.prev) return period.prevFrom && period.prevTo ? dayDiff(period.prevFrom, period.prevTo) + 1 : null
        return dayDiff(period.from, period.to) + 1
      }
      case 'neg': {
        const v = run(n.arg)
        return v === null ? null : -v
      }
      case 'bin': {
        const a = run(n.a)
        const b = run(n.b)
        if (a === null || b === null) return null
        if (n.op === '+') return a + b
        if (n.op === '-') return a - b
        if (n.op === '*') return a * b
        return b === 0 ? null : a / b
      }
      case 'cmp': {
        const cur = run(n.arg)
        const prev = run(toPrev(n.arg))
        if (cur === null || prev === null) return null
        if (n.fn === 'change') return cur - prev
        return prev === 0 ? null : cur / prev - 1
      }
      case 'agg': {
        const found = findColumn(tables, n.col)
        if (!found) throw new Error(`数据里没有“${n.col}”这一列`)
        const { table, col } = found
        const from = n.prev ? period.prevFrom : period.from
        const to = n.prev ? period.prevTo : period.to
        const which: 'cur' | 'prev' = n.prev ? 'prev' : 'cur'
        if (!from || !to) throw new Error('没有上期可比：数据不够两个周期')
        if (table.dateCol < 0) throw new Error(`${table.name} 里没有日期列，没法按周期取数`)
        const idx = table.dates.map((d, i) => (d && d >= from && d <= to ? i : -1)).filter((i) => i >= 0)
        const vals = idx.map((i) => table.rows[i][col]).filter((v): v is number => typeof v === 'number')
        const empty = idx.length - vals.length
        const have = new Set(idx.map((i) => table.dates[i]!))
        const gaps = table.daily ? rangeDates(from, to).filter((d) => !have.has(d)) : []
        if (!idx.length || empty || gaps.length) missing.push({ file: table.name, column: table.columns[col], period: which, dates: gaps, empty, noRows: !idx.length })
        if (!vals.length) return null
        let v: number
        switch (n.fn) {
          case 'sum':
            v = vals.reduce((a, b) => a + b, 0)
            break
          case 'avg':
            v = vals.reduce((a, b) => a + b, 0) / vals.length
            break
          case 'min':
            v = Math.min(...vals)
            break
          case 'max':
            v = Math.max(...vals)
            break
          case 'first':
            v = vals[0]
            break
          case 'last':
            v = vals[vals.length - 1]
            break
          default:
            v = vals.length
        }
        sources.push({ file: table.name, path: table.path, column: table.columns[col], fn: n.fn, period: which, from, to, rows: vals.length, value: v })
        return v
      }
    }
  }
  try {
    const value = run(node)
    return { value: value === null || !Number.isFinite(value) ? null : value, sources, missing }
  } catch (e) {
    return { value: null, sources, missing, error: (e as Error).message }
  }
}
