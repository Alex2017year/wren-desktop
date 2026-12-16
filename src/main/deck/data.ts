import { readZip } from './zip'
import { decodeXml } from './pptx'

export type Cell = number | string | null

/** One data file as a table, with its date column found and normalized to YYYY-MM-DD. */
export interface DataTable {
  path: string
  name: string
  columns: string[]
  rows: Cell[][]
  dateCol: number
  dates: (string | null)[]
  /** True when the dates are one row per day. */
  daily: boolean
}

export function parseCsv(text: string): string[][] {
  const s = text.replace(/^﻿/, '')
  const delim = (s.split('\n')[0].match(/\t/g)?.length ?? 0) > (s.split('\n')[0].match(/,/g)?.length ?? 0) ? '\t' : ','
  const rows: string[][] = []
  let row: string[] = []
  let cur = ''
  let q = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cur += '"'
          i++
        } else q = false
      } else cur += c
    } else if (c === '"') q = true
    else if (c === delim) {
      row.push(cur)
      cur = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++
      row.push(cur)
      cur = ''
      if (row.some((x) => x.trim() !== '')) rows.push(row)
      row = []
    } else cur += c
  }
  row.push(cur)
  if (row.some((x) => x.trim() !== '')) rows.push(row)
  return rows
}

function colIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)?.[0] ?? 'A'
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

/** First sheet of an .xlsx as rows of text and numbers. */
export function parseXlsx(buf: Buffer): Cell[][] {
  const files = readZip(buf)
  const get = (n: string): string | undefined => files.find((f) => f.name === n)?.data.toString('utf8')
  const shared: string[] = []
  const ss = get('xl/sharedStrings.xml')
  if (ss) {
    for (const si of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      shared.push(decodeXml([...si[1].matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join('')))
    }
  }
  const wb = get('xl/workbook.xml') ?? ''
  const firstRid = wb.match(/<sheet\b[^>]*?\s[\w.-]+:id="([^"]+)"/)?.[1]
  const rels = get('xl/_rels/workbook.xml.rels') ?? ''
  let target = 'xl/worksheets/sheet1.xml'
  if (firstRid) {
    const t = rels.match(new RegExp(`<Relationship\\b[^>]*Id="${firstRid}"[^>]*>`))?.[0].match(/Target="([^"]+)"/)?.[1]
    if (t) target = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '')
  }
  const sheet = get(target)
  if (!sheet) throw new Error('Excel 里没找到工作表')
  const out: Cell[][] = []
  for (const r of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: Cell[] = []
    for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]
      const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1]
      const t = attrs.match(/\bt="(\w+)"/)?.[1]
      const body = c[2] ?? ''
      const v = body.match(/<v>([^<]*)<\/v>/)?.[1]
      let val: Cell = null
      if (t === 's' && v !== undefined) val = shared[+v] ?? ''
      else if (t === 'inlineStr') val = decodeXml(body.match(/<t(?:\s[^>]*)?>([^<]*)<\/t>/)?.[1] ?? '')
      else if (t === 'str') val = v !== undefined ? decodeXml(v) : ''
      else if (v !== undefined) val = Number(v)
      const i = ref ? colIndex(ref) : row.length
      while (row.length < i) row.push(null)
      row[i] = val
    }
    if (row.some((x) => x !== null && x !== '')) out.push(row)
  }
  return out
}

function toNumber(v: Cell): number | null {
  if (v === null) return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = v.trim().replace(/[,\s$¥￥€£]/g, '')
  if (!s || s === '-' || /^n\/?a$/i.test(s)) return null
  const pct = s.endsWith('%')
  const n = Number(pct ? s.slice(0, -1) : s)
  if (!Number.isFinite(n)) return null
  return pct ? n / 100 : n
}

export function normDate(v: Cell, excel = false): string | null {
  if (v === null) return null
  if (typeof v === 'number') {
    // Excel serial dates.
    if (excel && v > 20000 && v < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000)
      return d.toISOString().slice(0, 10)
    }
    return null
  }
  const m = v.trim().match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/)
  if (!m) return null
  return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
}

export function addDays(d: string, n: number): string {
  const t = new Date(d + 'T00:00:00Z').getTime() + n * 86400000
  return new Date(t).toISOString().slice(0, 10)
}
export function dayDiff(a: string, b: string): number {
  return Math.round((new Date(b + 'T00:00:00Z').getTime() - new Date(a + 'T00:00:00Z').getTime()) / 86400000)
}

/** Turn raw rows (header first) into a table: numbers parsed, the date column found. */
export function toTable(path: string, name: string, raw: Cell[][], excel = false): DataTable {
  if (raw.length < 2) throw new Error(`${name} 里没有数据行`)
  const columns = raw[0].map((c, i) => (c === null || String(c).trim() === '' ? `列${i + 1}` : String(c).trim()))
  const body = raw.slice(1).map((r) => columns.map((_, i) => r[i] ?? null))
  let dateCol = columns.findIndex((c) => /^(date|day|日期|时间|统计日期|dt|ds)$/i.test(c))
  if (dateCol < 0) dateCol = columns.findIndex((_, i) => body.slice(0, 5).every((r) => normDate(r[i], excel)))
  const rows = body.map((r) => r.map((v, i) => (i === dateCol ? v : toNumber(v) ?? (typeof v === 'string' && v.trim() ? v.trim() : null))))
  const dates = dateCol >= 0 ? body.map((r) => normDate(r[dateCol], excel)) : body.map(() => null)
  const sorted = [...new Set(dates.filter((d): d is string => !!d))].sort()
  const gaps = sorted.slice(1).map((d, i) => dayDiff(sorted[i], d)).sort((a, b) => a - b)
  const daily = gaps.length > 0 && gaps[Math.floor(gaps.length / 2)] === 1
  return { path, name, columns, rows, dateCol, dates, daily }
}

export function readDataFile(path: string, name: string, buf: Buffer): DataTable {
  const lower = name.toLowerCase()
  if (lower.endsWith('.xlsx')) return toTable(path, name, parseXlsx(buf), true)
  if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) return toTable(path, name, parseCsv(buf.toString('utf8')))
  if (lower.endsWith('.xls')) throw new Error(`${name} 是旧版 Excel，先另存为 .xlsx`)
  throw new Error(`${name} 读不了，支持 .csv 和 .xlsx`)
}

export interface Period {
  from: string
  to: string
  prevFrom?: string
  prevTo?: string
}

export function dateSpan(tables: DataTable[]): { from: string; to: string } | null {
  const all = tables.flatMap((t) => t.dates.filter((d): d is string => !!d)).sort()
  return all.length ? { from: all[0], to: all[all.length - 1] } : null
}

/**
 * The period to update to: the latest window of the same length as the slide's old period,
 * compared with the window before it. Without an old period: last complete month, else last 7 days.
 */
export function defaultPeriod(tables: DataTable[], oldDays?: number): Period | null {
  const span = dateSpan(tables)
  if (!span) return null
  const total = dayDiff(span.from, span.to) + 1
  let len = oldDays && oldDays > 0 ? oldDays : 0
  if (!len) {
    // Whole months at the end?
    const end = new Date(span.to + 'T00:00:00Z')
    const lastDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate()
    if (end.getUTCDate() === lastDay && total >= 56) {
      const from = `${span.to.slice(0, 8)}01`
      const prevTo = addDays(from, -1)
      const prevFrom = `${prevTo.slice(0, 8)}01`
      return { from, to: span.to, prevFrom, prevTo }
    }
    len = total >= 14 ? 7 : total
  }
  const to = span.to
  const from = addDays(to, -(len - 1))
  if (dayDiff(span.from, from) >= len) return { from, to, prevFrom: addDays(from, -len), prevTo: addDays(from, -1) }
  return { from, to }
}
