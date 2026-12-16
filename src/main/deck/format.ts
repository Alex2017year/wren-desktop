/** How a number is written on the slide, so a new value can be written the same way. */
export interface NumFormat {
  sign: boolean // shows "+" on positives
  minus: string // "-" or "−"
  currency: string
  decimals: number
  comma: boolean
  suffix: string
  /** percent: shown ×100 with "%"; pp: percentage points, shown ×100; plain otherwise. */
  unit: 'percent' | 'pp' | 'plain'
  scale: number
  spaceBeforeSuffix: boolean
}

const SCALE: Record<string, number> = { 万: 1e4, 亿: 1e8, k: 1e3, K: 1e3, M: 1e6, B: 1e9 }

export function parseFormat(text: string): NumFormat {
  const m = text.trim().match(/^([+\-−]?)\s?([$¥￥€£]?)\s?([\d,]+)(?:\.(\d+))?(\s?)(%|pp|个百分点|万|亿|k|K|M|B|元|美元)?$/)
  if (!m) return { sign: false, minus: '-', currency: '', decimals: 0, comma: false, suffix: '', unit: 'plain', scale: 1, spaceBeforeSuffix: false }
  const suffix = m[6] ?? ''
  return {
    sign: m[1] === '+',
    minus: m[1] === '−' ? '−' : '-',
    currency: m[2] ?? '',
    decimals: m[4]?.length ?? 0,
    comma: m[3].includes(','),
    suffix,
    unit: suffix === '%' ? 'percent' : suffix === 'pp' || suffix === '个百分点' ? 'pp' : 'plain',
    scale: SCALE[suffix] ?? 1,
    spaceBeforeSuffix: !!m[5]
  }
}

/** The value a slide's text stands for: "71.4%" → 0.714, "$32,118" → 32118, "1.2万" → 12000. */
export function parseValue(text: string): number | null {
  const f = parseFormat(text)
  const m = text.trim().match(/^([+\-−]?)\s?[$¥￥€£]?\s?([\d,]+(?:\.\d+)?)/)
  if (!m) return null
  let v = Number(m[2].replace(/,/g, ''))
  if (m[1] === '-' || m[1] === '−') v = -v
  if (f.unit !== 'plain') v /= 100
  return v * f.scale
}

function group(int: string): string {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

export function formatValue(v: number, f: NumFormat): string {
  let n = v / f.scale
  if (f.unit !== 'plain') n *= 100
  const neg = n < 0 && Math.abs(n) >= 0.5 * 10 ** -f.decimals
  const abs = Math.abs(n).toFixed(f.decimals)
  const [int, dec] = abs.split('.')
  // Group thousands when the old text did, or when it had no chance to (a short old number).
  const body = (f.comma ? group(int) : int) + (dec ? '.' + dec : '')
  const sign = neg ? f.minus : f.sign && Number(abs) > 0 ? '+' : ''
  return `${sign}${f.currency}${body}${f.suffix ? (f.spaceBeforeSuffix ? ' ' : '') + f.suffix : ''}`
}

/** An old "$952" had no chance to show grouping; a new "$1204" follows money style and becomes "$1,204". */
export function withGrouping(f: NumFormat, oldText: string, value: number): NumFormat {
  if (f.comma || !f.currency) return f
  const oldInt = (oldText.match(/[\d,]+/)?.[0] ?? '').replace(/,/g, '').length
  const newInt = Math.floor(Math.abs(value / f.scale)).toString().length
  return oldInt <= 3 && newInt >= 4 ? { ...f, comma: true } : f
}
