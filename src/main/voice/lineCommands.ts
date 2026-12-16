// One command per line, run the moment its line is complete while the model keeps writing.
// This is what makes voice control feel immediate: the first click happens while the model is
// still planning the rest, instead of after a whole tool-call turn.
//
// Grammar and the lenient parsing follow Freefall's line commands
// (https://github.com/walidboulanouar/freefall, src/freefall/commands.py, MIT License,
// Copyright (c) 2026 Freefall contributors). TypeScript rewrite with a smaller verb set.
//
//   click X Y [left|right|middle] [xN]    double X Y        drag X1 Y1 X2 Y2
//   scroll X Y up|down|left|right [N]     type "text"       press COMBO [xN]
//   wait MS        open "App"        say "short reply"       done "summary"
//   click #N | press #N | focus #N | type #N "text"   (element N of the accessibility table)
//
// Coordinates are screenshot pixels. Lines that do not start with a verb are prose and ignored.

export type LineCommand =
  | { verb: 'click'; x: number; y: number; button: 'left' | 'right' | 'middle'; count: number }
  | { verb: 'drag'; x1: number; y1: number; x2: number; y2: number }
  | { verb: 'scroll'; x: number; y: number; direction: 'up' | 'down' | 'left' | 'right'; amount: number }
  | { verb: 'type'; text: string; id?: number }
  | { verb: 'press'; combo: string; count: number }
  | { verb: 'wait'; ms: number }
  | { verb: 'open'; app: string }
  | { verb: 'press_el'; id: number }
  | { verb: 'focus_el'; id: number }
  | { verb: 'say'; text: string }
  | { verb: 'done'; text: string }
  | { verb: 'invalid'; line: string; reason: string }

export interface ParseContext {
  /** Screenshot size the model was shown; coordinates must fall inside it. */
  width: number
  height: number
  /** Element numbers from the accessibility table the model was shown. */
  elements: Set<number>
}

const VERBS = new Set(['click', 'double', 'drag', 'scroll', 'type', 'press', 'wait', 'open', 'focus', 'say', 'done'])
const MAX_WAIT_MS = 5000
const MAX_REPEAT = 20

/** Strip what models wrap commands in: bullets, numbering, backticks, smart quotes. */
function clean(raw: string): string {
  let s = raw.trim()
  s = s.replace(/^`+|`+$/g, '').trim()
  s = s.replace(/^(?:[-*•]\s+|\d+[.)]\s+)/, '')
  s = s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
  return s.trim()
}

/** A double-quoted string with \" and \\ escapes; returns the text and what follows. */
function quoted(s: string): { text: string; rest: string } | null {
  const m = /^"((?:[^"\\]|\\.)*)"(.*)$/s.exec(s.trim())
  if (!m) return null
  return { text: m[1].replace(/\\(["\\])/g, '$1').replace(/\\n/g, '\n'), rest: m[2].trim() }
}

const invalid = (line: string, reason: string): LineCommand => ({ verb: 'invalid', line, reason })

export function parseLine(raw: string, ctx: ParseContext): LineCommand | null {
  const line = clean(raw)
  if (!line || line.startsWith('```')) return null
  const m = /^([a-zA-Z]+)\b\s*(.*)$/s.exec(line)
  if (!m) return null
  const verb = m[1].toLowerCase()
  if (!VERBS.has(verb)) return null
  // click(10, 20) and "10, 20": parentheses and commas become spaces for the numeric verbs.
  let rest = m[2].trim()
  const numericArgs = (): string[] => rest.replace(/^\(|\)$/g, '').replace(/,/g, ' ').split(/\s+/).filter(Boolean)

  const inFrame = (x: number, y: number): boolean => x >= 0 && y >= 0 && x <= ctx.width && y <= ctx.height
  const nums = (parts: string[], n: number): number[] | null => {
    const out = parts.slice(0, n).map(Number)
    return out.length === n && out.every((v) => Number.isFinite(v)) ? out : null
  }
  const element = (tok: string): number | null | 'bad' => {
    const e = /^#(\d+)$/.exec(tok)
    if (!e) return null
    const id = Number(e[1])
    return ctx.elements.has(id) ? id : 'bad'
  }
  const repeat = (tok: string | undefined): number | null => {
    const r = tok ? /^x(\d+)$/i.exec(tok) : null
    return r ? Math.min(MAX_REPEAT, Math.max(1, Number(r[1]))) : null
  }

  switch (verb) {
    case 'click':
    case 'double': {
      const parts = numericArgs()
      const el = parts[0] ? element(parts[0]) : null
      if (el === 'bad') return invalid(line, `no element ${parts[0]} in the table`)
      if (el !== null) return verb === 'click' ? { verb: 'press_el', id: el } : invalid(line, 'double takes coordinates')
      const xy = nums(parts, 2)
      if (!xy) return invalid(line, `${verb} needs X Y`)
      if (!inFrame(xy[0], xy[1])) return invalid(line, `(${xy[0]}, ${xy[1]}) is outside the ${ctx.width}x${ctx.height} screenshot`)
      let button: 'left' | 'right' | 'middle' = 'left'
      let count = verb === 'double' ? 2 : 1
      for (const tok of parts.slice(2)) {
        const t = tok.toLowerCase()
        if (t === 'left' || t === 'right' || t === 'middle') button = t
        else if (repeat(t)) count = repeat(t)!
      }
      return { verb: 'click', x: xy[0], y: xy[1], button, count }
    }
    case 'drag': {
      const v = nums(numericArgs(), 4)
      if (!v) return invalid(line, 'drag needs X1 Y1 X2 Y2')
      if (!inFrame(v[0], v[1]) || !inFrame(v[2], v[3])) return invalid(line, 'drag goes outside the screenshot')
      return { verb: 'drag', x1: v[0], y1: v[1], x2: v[2], y2: v[3] }
    }
    case 'scroll': {
      const parts = numericArgs()
      const xy = nums(parts, 2)
      const dir = parts[2]?.toLowerCase()
      if (!xy || (dir !== 'up' && dir !== 'down' && dir !== 'left' && dir !== 'right')) return invalid(line, 'scroll needs X Y up|down|left|right [N]')
      if (!inFrame(xy[0], xy[1])) return invalid(line, 'scroll point is outside the screenshot')
      const n = Number(parts[3])
      return { verb: 'scroll', x: xy[0], y: xy[1], direction: dir, amount: Number.isFinite(n) && n > 0 ? Math.min(MAX_REPEAT, Math.round(n)) : 3 }
    }
    case 'type': {
      let id: number | undefined
      const el = /^(#\d+)\s+(.*)$/s.exec(rest)
      if (el) {
        const e = element(el[1])
        if (e === 'bad') return invalid(line, `no element ${el[1]} in the table`)
        id = e ?? undefined
        rest = el[2]
      }
      const q = quoted(rest)
      if (!q) return invalid(line, 'type needs "text"')
      return id === undefined ? { verb: 'type', text: q.text } : { verb: 'type', text: q.text, id }
    }
    case 'press': {
      const parts = rest.split(/\s+/).filter(Boolean)
      if (!parts[0]) return invalid(line, 'press needs a key')
      const el = element(parts[0])
      if (el === 'bad') return invalid(line, `no element ${parts[0]} in the table`)
      if (el !== null) return { verb: 'press_el', id: el }
      return { verb: 'press', combo: parts[0].toLowerCase(), count: repeat(parts[1]) ?? 1 }
    }
    case 'focus': {
      const el = element(rest.split(/\s+/)[0] ?? '')
      if (el === null || el === 'bad') return invalid(line, 'focus needs #N from the table')
      return { verb: 'focus_el', id: el }
    }
    case 'wait': {
      const ms = Number(rest.split(/\s+/)[0])
      if (!Number.isFinite(ms) || ms < 0) return invalid(line, 'wait needs MS')
      return { verb: 'wait', ms: Math.min(MAX_WAIT_MS, Math.round(ms)) }
    }
    case 'open':
    case 'say':
    case 'done': {
      const q = quoted(rest)
      const text = q ? q.text : rest
      if (verb === 'open') return text ? { verb: 'open', app: text } : invalid(line, 'open needs "App"')
      return { verb, text }
    }
  }
  return null
}

/**
 * Feed it the model's reply as it grows (the whole text so far, each time); it returns the commands
 * whose lines just completed, each once. After `done` it yields nothing more. If the text that
 * already ran is rewritten (a retried stream), it throws: half of two plans must not run.
 */
export class LineParser {
  private consumed = 0
  private ranText = ''
  private finished = false

  constructor(private ctx: ParseContext) {}

  feed(text: string): LineCommand[] {
    if (!text.startsWith(this.ranText)) throw new Error('reply diverged from the lines already run')
    const out: LineCommand[] = []
    let nl = text.indexOf('\n', this.consumed)
    while (nl !== -1 && !this.finished) {
      this.take(text.slice(this.consumed, nl), out)
      this.consumed = nl + 1
      this.ranText = text.slice(0, this.consumed)
      nl = text.indexOf('\n', this.consumed)
    }
    this.pending = text.slice(this.consumed)
    return out
  }

  /** The reply ended: run its last line if it had no newline. */
  finish(): LineCommand[] {
    const out: LineCommand[] = []
    if (this.pending && !this.finished) this.take(this.pending, out)
    this.pending = ''
    this.finished = true
    return out
  }

  private pending = ''

  private take(line: string, out: LineCommand[]): void {
    const cmd = parseLine(line, this.ctx)
    if (!cmd) return
    out.push(cmd)
    if (cmd.verb === 'done') this.finished = true
  }
}
