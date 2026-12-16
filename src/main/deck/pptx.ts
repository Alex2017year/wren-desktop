import { readZip, writeZip, type ZipFile } from './zip'

/** One <a:t> run: its decoded text and where its escaped text sits in the slide XML. */
interface Run {
  rawStart: number
  rawEnd: number
  text: string
}

interface Para {
  runs: Run[]
  text: string
}

/** A text shape or a table cell, with its position on the slide (EMU). */
export interface Block {
  kind: 'shape' | 'cell'
  x: number
  y: number
  w: number
  h: number
  paras: Para[]
  text: string
  isTitle: boolean
  /** Largest font size in the shape, in hundredths of a point. */
  size?: number
  table?: number
  row?: number
  col?: number
}

export interface SlideInfo {
  index: number // 1-based, in presentation order
  part: string // ppt/slides/slideN.xml
  title: string
  blocks: Block[]
}

/** A number (or a date range) found in a slide's text, with what it most likely stands for. */
export interface FoundToken {
  id: string
  slide: number
  kind: 'number' | 'period' | 'days'
  /** Short human label, e.g. "日均 DAU · 环比" or "内购收入 · 本期". */
  label: string
  /** The paragraph it sits in, as shown on the slide. */
  context: string
  text: string
  block: number
  para: number
  start: number
  end: number
}

export interface Deck {
  files: ZipFile[]
  slides: SlideInfo[]
  width: number
  height: number
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
export function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
    return ENT[e] ?? m
  })
}
export function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function* matches(re: RegExp, s: string, from = 0, to = s.length): Generator<RegExpExecArray> {
  const r = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
  r.lastIndex = from
  let m: RegExpExecArray | null
  while ((m = r.exec(s)) && m.index < to) {
    if (m.index + m[0].length > to) break
    yield m
    if (m[0].length === 0) r.lastIndex++
  }
}

function parasIn(xml: string, from: number, to: number): Para[] {
  const out: Para[] = []
  for (const pm of matches(/<a:p(?=[\s>/])(?:\/>|[\s\S]*?<\/a:p>)/, xml, from, to)) {
    const runs: Run[] = []
    for (const tm of matches(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/, xml, pm.index, pm.index + pm[0].length)) {
      const rawStart = tm.index + tm[0].indexOf('>') + 1
      runs.push({ rawStart, rawEnd: rawStart + tm[1].length, text: decodeXml(tm[1]) })
    }
    out.push({ runs, text: runs.map((r) => r.text).join('') })
  }
  return out
}

function xfrm(xml: string, from: number, to: number): { x: number; y: number; w: number; h: number } {
  const seg = xml.slice(from, to)
  const off = seg.match(/<a:off x="(-?\d+)" y="(-?\d+)"/)
  const ext = seg.match(/<a:ext cx="(\d+)" cy="(\d+)"/)
  return { x: off ? +off[1] : 0, y: off ? +off[2] : 0, w: ext ? +ext[1] : 0, h: ext ? +ext[2] : 0 }
}

export function parseSlide(xml: string, index: number, part: string): SlideInfo {
  const blocks: Block[] = []
  let tableNo = 0
  for (const m of matches(/<p:sp(?=[\s>])[\s\S]*?<\/p:sp>|<p:graphicFrame(?=[\s>])[\s\S]*?<\/p:graphicFrame>/, xml)) {
    const start = m.index
    const end = start + m[0].length
    const pos = xfrm(xml, start, end)
    if (m[0].startsWith('<p:sp')) {
      const paras = parasIn(xml, start, end)
      const text = paras.map((p) => p.text).join('\n')
      if (!text.trim()) continue
      const isTitle = /<p:ph[^>]*type="(?:title|ctrTitle)"/.test(m[0])
      const size = Math.max(0, ...[...m[0].matchAll(/<a:(?:rPr|defRPr|endParaRPr)\b[^>]*\ssz="(\d+)"/g)].map((x) => +x[1]))
      blocks.push({ kind: 'shape', ...pos, paras, text, isTitle, size })
    } else if (m[0].includes('<a:tbl>')) {
      tableNo++
      let row = 0
      for (const tr of matches(/<a:tr(?=[\s>])[\s\S]*?<\/a:tr>/, xml, start, end)) {
        let col = 0
        for (const tc of matches(/<a:tc(?=[\s>/])(?:\/>|[\s\S]*?<\/a:tc>)/, xml, tr.index, tr.index + tr[0].length)) {
          const paras = parasIn(xml, tc.index, tc.index + tc[0].length)
          const text = paras.map((p) => p.text).join('\n')
          blocks.push({ kind: 'cell', ...pos, paras, text, isTitle: false, table: tableNo, row, col })
          col++
        }
        row++
      }
    }
  }
  const shapes = blocks.filter((b) => b.kind === 'shape')
  // No title placeholder: take the biggest words that aren't a number, then the top-most shape.
  const wordy = shapes.filter((b) => b.text.replace(/[\d\s.,%$¥€£+\-−]/g, '').replace(/\p{P}/gu, '').length >= 2)
  const biggest = [...wordy].sort((a, b) => (b.size ?? 0) - (a.size ?? 0) || a.y - b.y)[0]
  const titled =
    shapes.find((b) => b.isTitle) ??
    (biggest?.size ? biggest : undefined) ??
    [...shapes].sort((a, b) => a.y - b.y || a.x - b.x)[0]
  if (titled) titled.isTitle = true
  return { index, part, title: titled ? titled.text.replace(/\s+/g, ' ').trim() : '', blocks }
}

function relTargets(files: ZipFile[]): Map<string, string> {
  const rels = files.find((f) => f.name === 'ppt/_rels/presentation.xml.rels')
  const map = new Map<string, string>()
  if (!rels) return map
  for (const m of matches(/<Relationship\b[^>]*>/, rels.data.toString('utf8'))) {
    const id = m[0].match(/\bId="([^"]+)"/)?.[1]
    const target = m[0].match(/\bTarget="([^"]+)"/)?.[1]
    if (id && target) map.set(id, target.startsWith('/') ? target.slice(1) : 'ppt/' + target.replace(/^\.\//, ''))
  }
  return map
}

export function openDeck(buf: Buffer): Deck {
  let files: ZipFile[]
  try {
    files = readZip(buf)
  } catch {
    throw new Error('这不是能读的 PPT 文件（.pptx）')
  }
  const pres = files.find((f) => f.name === 'ppt/presentation.xml')
  if (!pres) throw new Error('这不是 PowerPoint 文件（.pptx）')
  const xml = pres.data.toString('utf8')
  const size = xml.match(/<p:sldSz cx="(\d+)" cy="(\d+)"/)
  const targets = relTargets(files)
  const slides: SlideInfo[] = []
  let i = 0
  for (const m of matches(/<p:sldId\b[^>]*?\s[\w.-]+:id="([^"]+)"/, xml)) {
    const part = targets.get(m[1])
    const f = part && files.find((x) => x.name === part)
    if (!f) continue
    i++
    slides.push(parseSlide(f.data.toString('utf8'), i, part))
  }
  return { files, slides, width: size ? +size[1] : 12192000, height: size ? +size[2] : 6858000 }
}

/** Find the slide the user means: by number ("2"), or by words in its title ("变现效率"). */
export function findSlide(deck: Deck, query: string): SlideInfo | null {
  const q = query.trim()
  if (!q) return null
  if (/^\d+$/.test(q)) {
    const n = +q
    // "2" may mean the 2nd slide or the slide titled "2. …"; the title wins.
    const byTitle = deck.slides.find((s) => new RegExp(`^${n}\\s*[.、．]`).test(s.title))
    return byTitle ?? deck.slides[n - 1] ?? null
  }
  const norm = (s: string): string => s.replace(/[\s.、．:：]/g, '').toLowerCase()
  const nq = norm(q)
  return (
    deck.slides.find((s) => norm(s.title) === nq) ??
    deck.slides.find((s) => norm(s.title).includes(nq)) ??
    deck.slides.find((s) => norm(s.title).includes(norm(q.replace(/^\d+\s*[.、．]\s*/, '')))) ??
    null
  )
}

const DATE = String.raw`\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?`
const PERIOD_RE = new RegExp(`(${DATE})\\s*(?:至|到|~|～|-|—|–)\\s*(${DATE})`, 'g')
const SINGLE_DATE_RE = new RegExp(`${DATE}|\\d{1,2}月\\d{1,2}日|\\d{4}年(?:\\d{1,2}月)?|Q[1-4]|\\d{4}\\s*Q[1-4]`, 'g')
export const NUMBER_RE = /([+\-−]?)\s?([$¥￥€£]?)\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s?(%|pp|个百分点|万|亿|k|K|M|B|元|美元)?/g

function labelText(s: string): string {
  return s
    .replace(/[：:，,。；;（）()\s]+$/g, '')
    .replace(/^[：:，,。；;（）()\s]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** All numbers and date ranges on a slide, each labelled from its own words, its table headers or the label above it. */
export function findTokens(slide: SlideInfo, slideHeight: number): FoundToken[] {
  const out: FoundToken[] = []
  const numericOnly = (t: string): boolean => {
    const rest = t.replace(new RegExp(NUMBER_RE.source, 'g'), '').replace(/[\s环比同比较上期本期]/g, '')
    return rest.length === 0
  }
  // A label above a number: the closest text block above that overlaps horizontally and has no numbers of its own.
  const anchorFor = (b: Block): string => {
    let best: Block | null = null
    for (const o of slide.blocks) {
      if (o === b || o.kind !== 'shape' || o.isTitle) continue
      if (o.y >= b.y) continue
      if (o.x + o.w <= b.x || o.x >= b.x + b.w) continue
      if (b.y - o.y > Math.max(b.h, o.h) * 3) continue
      if (new RegExp(NUMBER_RE.source).test(o.text)) continue
      if (!best || o.y > best.y) best = o
    }
    return best ? labelText(best.text) : ''
  }
  const cellText = (table: number, row: number, col: number): string =>
    labelText(slide.blocks.find((x) => x.kind === 'cell' && x.table === table && x.row === row && x.col === col)?.text ?? '')

  slide.blocks.forEach((b, bi) => {
    // Page numbers in the footer.
    if (b.kind === 'shape' && /^\s*\d{1,3}\s*$/.test(b.text) && b.y > slideHeight * 0.85) return
    b.paras.forEach((p, pi) => {
      const taken: [number, number][] = []
      const free = (s: number, e: number): boolean => !taken.some(([a, z]) => s < z && e > a)
      for (const m of p.text.matchAll(PERIOD_RE)) {
        const s = m.index!
        taken.push([s, s + m[0].length])
        out.push({ id: `${slide.index}:${bi}:${pi}:${s}`, slide: slide.index, kind: 'period', label: '统计周期', context: p.text, text: m[0], block: bi, para: pi, start: s, end: s + m[0].length })
      }
      for (const m of p.text.matchAll(SINGLE_DATE_RE)) taken.push([m.index!, m.index! + m[0].length])
      // "2. 变现效率": the section number in a title.
      if (b.isTitle) {
        const lead = p.text.match(/^\s*\d+(?:\.\d+)*\s*[.、．]?/)
        if (lead) taken.push([0, lead[0].length])
      }
      for (const m of p.text.matchAll(NUMBER_RE)) {
        let s = m.index!
        let text = m[0]
        // Trim spaces the pattern allowed at the edges.
        const lead = text.length - text.trimStart().length
        s += lead
        text = text.trim()
        const e = s + text.length
        if (!/\d/.test(text) || !free(s, e)) continue
        const before = p.text[s - 1] ?? ''
        const after = p.text[e] ?? ''
        if (/[A-Za-z0-9_.]/.test(before) || /[A-Za-z0-9_]/.test(after)) continue
        taken.push([s, e])
        const id = `${slide.index}:${bi}:${pi}:${s}`
        const afterText = p.text.slice(e)
        if (/^\s*(?:天|日)/.test(afterText) && /(?:前|近|过去)\s*$/.test(p.text.slice(0, s))) {
          out.push({ id, slide: slide.index, kind: 'days', label: '对比天数', context: p.text, text, block: bi, para: pi, start: s, end: e })
          continue
        }
        let label: string
        if (b.kind === 'cell') {
          const row = cellText(b.table!, b.row!, 0)
          const col = cellText(b.table!, 0, b.col!)
          label = [row, col].filter(Boolean).join(' · ')
        } else {
          const own = labelText(p.text.slice(0, s) + (p.text.slice(e).match(/^\s*[^，,。；;]*/)?.[0] ?? '').replace(/^\s+/, ' '))
          const generic = own.length <= 4
          const anchor = generic || numericOnly(p.text) ? anchorFor(b) : ''
          label = [anchor, own].filter(Boolean).join(' · ') || anchor || own || '未命名数字'
          if (!generic && !anchor) label = labelText(p.text.slice(0, s)) || own
        }
        out.push({ id, slide: slide.index, kind: 'number', label, context: p.text, text, block: bi, para: pi, start: s, end: e })
      }
    })
  })
  return out
}

/** Replace token texts in one slide's XML. Edits are keyed by token; formatting runs are kept. */
export function applyEdits(xml: string, slide: SlideInfo, edits: { token: FoundToken; text: string }[]): string {
  // Group by paragraph and rewrite run texts right to left.
  const runEdits = new Map<Run, string>()
  const byPara = new Map<string, { token: FoundToken; text: string }[]>()
  for (const e of edits) {
    const k = `${e.token.block}:${e.token.para}`
    byPara.set(k, [...(byPara.get(k) ?? []), e])
  }
  for (const [k, list] of byPara) {
    const [bi, pi] = k.split(':').map(Number)
    const para = slide.blocks[bi]?.paras[pi]
    if (!para) throw new Error('PPT 的这一段文字找不到了')
    const texts = para.runs.map((r) => r.text)
    // Absolute char start of each run within the paragraph.
    const starts: number[] = []
    let acc = 0
    for (const t of texts) {
      starts.push(acc)
      acc += t.length
    }
    for (const e of [...list].sort((a, b) => b.token.start - a.token.start)) {
      if (para.text.slice(e.token.start, e.token.end) !== e.token.text) throw new Error(`PPT 里“${e.token.text}”已经变了，重新分析一次`)
      const ra = starts.findIndex((s, i) => e.token.start >= s && e.token.start < s + texts[i].length || (texts[i].length === 0 && e.token.start === s))
      const rb = starts.findIndex((s, i) => e.token.end > s && e.token.end <= s + texts[i].length)
      if (ra < 0 || rb < 0) throw new Error('PPT 的这一段文字找不到了')
      const a0 = e.token.start - starts[ra]
      const b1 = e.token.end - starts[rb]
      if (ra === rb) {
        texts[ra] = texts[ra].slice(0, a0) + e.text + texts[ra].slice(b1)
      } else {
        const tail = texts[rb].slice(b1)
        texts[ra] = texts[ra].slice(0, a0) + e.text
        for (let i = ra + 1; i < rb; i++) texts[i] = ''
        texts[rb] = tail
      }
    }
    para.runs.forEach((r, i) => {
      if (texts[i] !== r.text) runEdits.set(r, texts[i])
    })
  }
  const ordered = [...runEdits.entries()].sort((a, b) => b[0].rawStart - a[0].rawStart)
  let out = xml
  for (const [run, text] of ordered) out = out.slice(0, run.rawStart) + escapeXml(text) + out.slice(run.rawEnd)
  return out
}

/** Write a new pptx with one slide's numbers replaced; every other part is copied unchanged. */
export function writeDeck(deck: Deck, slide: SlideInfo, edits: { token: FoundToken; text: string }[]): Buffer {
  const files = deck.files.map((f) => {
    if (f.name !== slide.part) return f
    return { name: f.name, data: Buffer.from(applyEdits(f.data.toString('utf8'), slide, edits), 'utf8') }
  })
  return writeZip(files)
}
