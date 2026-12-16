/** A piece of a file: one section or a few paragraphs, with where it came from. */
export interface Passage {
  heading: string
  lineStart: number
  lineEnd: number
  text: string
}

const MAX_CHARS = 700
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/

/**
 * Split text into passages. Markdown headings start a new section; inside a section,
 * blank-line paragraphs are packed together up to about MAX_CHARS. Line numbers are 1-based.
 */
export function chunkText(text: string, maxChars = MAX_CHARS): Passage[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: Passage[] = []
  let heading = ''
  let buf: string[] = []
  let start = 0
  let end = 0

  const flush = (): void => {
    const body = buf.join('\n').trim()
    if (body) out.push({ heading, lineStart: start, lineEnd: end, text: body })
    buf = []
  }

  let para: string[] = []
  let paraStart = 0
  const endPara = (lastLine: number): void => {
    if (!para.length) return
    const p = para.join('\n')
    const size = buf.join('\n').length
    if (buf.length && size + p.length > maxChars) flush()
    if (!buf.length) start = paraStart
    // A single paragraph longer than the limit is cut into pieces of whole lines.
    if (p.length > maxChars) {
      let piece: string[] = []
      let pieceStart = paraStart
      para.forEach((l, i) => {
        if (piece.length && piece.join('\n').length + l.length > maxChars) {
          buf = piece
          start = pieceStart
          end = paraStart + i - 1
          flush()
          piece = []
          pieceStart = paraStart + i
        }
        piece.push(l)
      })
      buf = piece
      start = pieceStart
    } else buf.push(p)
    end = lastLine
    para = []
  }

  lines.forEach((raw, i) => {
    const n = i + 1
    const m = raw.match(HEADING)
    if (m) {
      endPara(n - 1)
      flush()
      heading = m[2].trim()
      return
    }
    if (!raw.trim()) {
      endPara(n - 1)
      return
    }
    if (!para.length) paraStart = n
    para.push(raw)
  })
  endPara(lines.length)
  flush()
  return out
}

/**
 * Words for search: Latin words and numbers lower-cased; CJK text as single characters and
 * overlapping pairs, so "退款政策" matches "退款" without a dictionary.
 */
export function tokenize(text: string): string[] {
  const out: string[] = []
  const lower = text.toLowerCase()
  for (const m of lower.matchAll(/[a-z0-9][a-z0-9._-]*|[㐀-鿿豈-﫿]+/g)) {
    const w = m[0]
    if (/^[㐀-鿿豈-﫿]/.test(w)) {
      for (let i = 0; i < w.length; i++) {
        out.push(w[i])
        if (i + 1 < w.length) out.push(w.slice(i, i + 2))
      }
    } else {
      const t = w.replace(/[._-]+$/, '')
      if (t.length > 1 || /\d/.test(t)) out.push(t)
    }
  }
  return out
}

const STOP = new Set(['the', 'and', 'for', 'you', 'are', 'is', 'to', 'of', 'in', 'a', 'it', 'on', 'we', 'i', '的', '了', '是', '我', '你', '在', '吗', '吧', '呢', '啊', '和', '有', '也', '就', '都', '这', '那'])

export interface IndexedDoc<T> {
  item: T
  terms: Map<string, number>
  length: number
}

/** Okapi BM25 over passages. Small and in memory: a few thousand passages at most. */
export class Bm25<T> {
  private docs: IndexedDoc<T>[] = []
  private df = new Map<string, number>()
  private avgLen = 0

  constructor(items: { item: T; text: string }[]) {
    for (const { item, text } of items) {
      const terms = new Map<string, number>()
      const toks = tokenize(text).filter((t) => !STOP.has(t))
      for (const t of toks) terms.set(t, (terms.get(t) ?? 0) + 1)
      for (const t of terms.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1)
      this.docs.push({ item, terms, length: toks.length })
    }
    this.avgLen = this.docs.reduce((a, d) => a + d.length, 0) / Math.max(1, this.docs.length)
  }

  get size(): number {
    return this.docs.length
  }

  search(query: string, k = 6): { item: T; score: number }[] {
    const q = [...new Set(tokenize(query).filter((t) => !STOP.has(t)))]
    if (!q.length || !this.docs.length) return []
    const N = this.docs.length
    const k1 = 1.2
    const b = 0.75
    const scored = this.docs.map((d) => {
      let s = 0
      for (const t of q) {
        const f = d.terms.get(t)
        if (!f) continue
        const df = this.df.get(t) ?? 0
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
        s += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / (this.avgLen || 1)))
      }
      return { item: d.item, score: s }
    })
    return scored
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, k)
  }
}
