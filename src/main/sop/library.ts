import { promises as fs } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { SopDeckRecipe, SopDraft, SopEntry, SopItem, SopMatch } from '@shared/types'
import { phraseScore } from './match'

const MATCH_MIN = 0.6

function fm(v: string | string[]): string {
  return JSON.stringify(v)
}

function oneLine(s: string): string {
  return s.replace(/\s*\n\s*/g, ' ').trim()
}

function refNote(it: SopItem): string {
  if (it.mine) return '（你写的）'
  return it.refs.length ? `（出处 ${it.refs.join('、')}）` : ''
}

function slug(title: string): string {
  const s = title
    .replace(/[\\/:*?"<>|#^[\]]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 50)
  return s || 'SOP'
}

function ymd(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The Markdown a SOP is saved as. Plain enough to edit by hand and to read as a knowledge file. */
export function toMarkdown(d: SopDraft, id: string, now = Date.now()): string {
  const used = new Set([...d.inputs, ...d.steps, ...d.checks, ...d.pitfalls].flatMap((i) => (i.mine ? [] : i.refs)))
  const out: string[] = [
    '---',
    'wren: sop',
    `id: ${id}`,
    `title: ${fm(d.title)}`,
    `goal: ${fm(d.goal)}`,
    `triggers: ${fm(d.triggers)}`,
    `from: ${fm(d.convTitle)}`,
    `updated: ${ymd(now)}`,
    '---',
    '',
    `# ${oneLine(d.title)}`,
    ''
  ]
  if (d.goal) out.push(`目标：${oneLine(d.goal)}`, '')
  if (d.triggers.length) out.push(`什么时候用：${d.triggers.join('、')}`, '')
  const section = (name: string, items: SopItem[], bullet: (i: number) => string): void => {
    if (!items.length) return
    out.push(`## ${name}`, '')
    items.forEach((it, i) => out.push(`${bullet(i)}${oneLine(it.text)} ${refNote(it)}`.trimEnd()))
    out.push('')
  }
  section('输入', d.inputs, () => '- ')
  section('步骤', d.steps, (i) => `${i + 1}. `)
  section('检查', d.checks, () => '- [ ] ')
  section('坑', d.pitfalls, () => '- ')
  const cited = d.record.filter((r) => used.has(r.id))
  if (cited.length) {
    out.push('## 出处', '', `来自对话「${oneLine(d.convTitle) || '未命名'}」的记录：`, '')
    for (const r of cited) out.push(`- ${r.id} ${r.label}：${oneLine(r.text).slice(0, 160)}`)
    out.push('')
  }
  if (d.deck.length) {
    out.push('## PPT 公式', '', '下次更新同一页时，Wren 会先用这些公式（你可以直接改这里）：', '', '```wren-deck', JSON.stringify(d.deck, null, 2), '```', '')
  }
  return out.join('\n')
}

interface Parsed {
  id: string
  title: string
  goal: string
  triggers: string[]
  steps: number
  body: string
  deck: SopDeckRecipe[]
}

function parseValue(v: string): unknown {
  const t = v.trim()
  if (t.startsWith('"') || t.startsWith('[')) {
    try {
      return JSON.parse(t)
    } catch {
      return t
    }
  }
  return t
}

/** Reads a SOP file back, tolerating hand edits: no front matter still gives a title from the first heading. */
export function parseMarkdown(text: string, fallbackName: string): Parsed {
  const meta: Record<string, unknown> = {}
  let body = text
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (m) {
    body = text.slice(m[0].length)
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^([A-Za-z_]+):\s*(.*)$/.exec(line)
      if (kv) meta[kv[1]] = parseValue(kv[2])
    }
  }
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim()
  const stepsPart = /^##\s*步骤\s*$([\s\S]*?)(?=^##\s|$(?![\s\S]))/m.exec(body)?.[1] ?? ''
  const steps = stepsPart.split('\n').filter((l) => /^\s*\d+[.、)]\s+\S/.test(l)).length
  let deck: SopDeckRecipe[] = []
  const block = /```wren-deck\s*\n([\s\S]*?)```/.exec(body)
  if (block) {
    try {
      const j = JSON.parse(block[1]) as unknown
      if (Array.isArray(j))
        deck = j
          .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
          .map((r) => ({
            slideTitle: str(r.slideTitle),
            pptxName: str(r.pptxName),
            formulas: (Array.isArray(r.formulas) ? r.formulas : [])
              .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object')
              .map((f) => ({ label: str(f.label), formula: str(f.formula) }))
              .filter((f) => f.label && f.formula),
            kept: (Array.isArray(r.kept) ? r.kept : []).map(str).filter(Boolean)
          }))
          .filter((r) => r.slideTitle && (r.formulas.length || r.kept.length))
    } catch {
      deck = []
    }
  }
  const triggers = Array.isArray(meta.triggers) ? meta.triggers.map(str).filter(Boolean) : []
  return {
    id: str(meta.id) || `file:${fallbackName}`,
    title: str(meta.title) || heading || fallbackName.replace(/\.md$/i, ''),
    goal: str(meta.goal),
    triggers,
    steps,
    body: body.replace(/^##\s*出处[\s\S]*?(?=^##\s|$(?![\s\S]))/m, ''),
    deck
  }
}

/** Saved SOPs: one Markdown file each, in a folder the user can open, edit and add as a knowledge source. */
export class SopLibrary {
  private cache: { entry: SopEntry; body: string }[] | null = null

  constructor(private dirFn: () => string) {}

  get dir(): string {
    return this.dirFn()
  }

  invalidate(): void {
    this.cache = null
  }

  private async load(): Promise<{ entry: SopEntry; body: string }[]> {
    if (this.cache) return this.cache
    const dir = this.dir
    let names: string[] = []
    try {
      names = (await fs.readdir(dir)).filter((n) => /\.md$/i.test(n) && !n.startsWith('.'))
    } catch {
      names = []
    }
    const out: { entry: SopEntry; body: string }[] = []
    for (const name of names.slice(0, 500)) {
      const file = join(dir, name)
      try {
        const st = await fs.stat(file)
        if (!st.isFile() || st.size > 512 * 1024) continue
        const p = parseMarkdown(await fs.readFile(file, 'utf8'), name)
        out.push({ entry: { id: p.id, title: p.title, goal: p.goal, triggers: p.triggers, file, name, updatedAt: st.mtimeMs, steps: p.steps, deck: p.deck }, body: p.body })
      } catch {
        // An unreadable file is skipped, not fatal.
      }
    }
    out.sort((a, b) => b.entry.updatedAt - a.entry.updatedAt)
    this.cache = out
    return out
  }

  async list(): Promise<SopEntry[]> {
    return (await this.load()).map((x) => ({ ...x.entry }))
  }

  /** Writes a new file, or overwrites `replaceId`'s file; returns the entry. */
  async save(d: SopDraft, replaceId?: string): Promise<SopEntry> {
    const dir = this.dir
    await fs.mkdir(dir, { recursive: true })
    const all = await this.load()
    const old = replaceId ? all.find((x) => x.entry.id === replaceId) : undefined
    const id = old?.entry.id.startsWith('file:') ? randomUUID() : (old?.entry.id ?? randomUUID())
    let file = old?.entry.file
    if (!file) {
      const base = slug(d.title)
      file = join(dir, `${base}.md`)
      for (let i = 2; await exists(file); i++) file = join(dir, `${base}-${i}.md`)
    }
    await fs.writeFile(file, toMarkdown(d, id), 'utf8')
    this.invalidate()
    const e = (await this.load()).find((x) => x.entry.file === file)
    if (!e) throw new Error('保存后没读到文件')
    return { ...e.entry }
  }

  async read(id: string): Promise<{ entry: SopEntry; text: string } | null> {
    const e = (await this.load()).find((x) => x.entry.id === id)
    if (!e) return null
    return { entry: { ...e.entry }, text: await fs.readFile(e.entry.file, 'utf8') }
  }

  async remove(id: string): Promise<boolean> {
    const e = (await this.load()).find((x) => x.entry.id === id)
    if (!e) return false
    // Only files inside the SOP folder.
    if (resolve(e.entry.file, '..') !== resolve(this.dir)) return false
    await fs.unlink(e.entry.file)
    this.invalidate()
    return true
  }

  /** SOPs whose title or a trigger phrase is mostly in `text`, best first. */
  async match(text: string, k = 3): Promise<SopMatch[]> {
    if (keyLen(text) < 2) return []
    return (await this.load())
      .map((x) => ({ entry: { ...x.entry }, score: phraseScore([x.entry.title, ...x.entry.triggers], text) }))
      .filter((m) => m.score >= MATCH_MIN)
      .sort((a, b) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt)
      .slice(0, k)
  }

  /** The formulas saved for a slide, newest SOP first. */
  async recipes(): Promise<{ title: string; recipe: SopDeckRecipe }[]> {
    return (await this.load()).flatMap((x) => x.entry.deck.map((recipe) => ({ title: x.entry.title, recipe })))
  }

  fileName(file: string): string {
    return basename(file)
  }
}

function keyLen(text: string): number {
  return text.trim().length
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.stat(p)
    return true
  } catch {
    return false
  }
}
