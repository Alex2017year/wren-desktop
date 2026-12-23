import { createHash } from 'node:crypto'
import type { MemoryItem, MemoryKind, MemoryView } from '@shared/types'

export const MEMORY_KINDS: MemoryKind[] = ['preference', 'profile', 'project', 'other']
export const KIND_LABEL: Record<MemoryKind, string> = { preference: '偏好', profile: '关于你', project: '进行中', other: '其他' }

/** Longest note, in characters. A note is one fact, not a document. */
export const MAX_ITEM_CHARS = 500
/** Longest rules file, in characters. */
export const MAX_RULES_CHARS = 20000
/** Most notes kept. Past this, Wren is told to merge or drop old ones before adding. */
export const MAX_ITEMS = 200
/** Characters of memory put into each system prompt (rules + notes). */
export const PROMPT_BUDGET = 8000

const HEADER = [
  '# Wren 记下的',
  '',
  '<!-- 每条一行，可以直接改文字或删掉整行。行尾的注释是 Wren 用的编号和日期，改文字时留着它。 -->',
  ''
]

/** One line, no Markdown comment markers (they would break the file), at most MAX_ITEM_CHARS. */
export function cleanText(text: string): string {
  return text
    .replace(/<!--|-->/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ITEM_CHARS)
}

/** For spotting the same note written twice: case, spaces and end punctuation do not count. */
export function normalize(text: string): string {
  return cleanText(text)
    .toLowerCase()
    .replace(/[\s。．.！!？?，,；;：:、"'“”‘’]+/g, '')
}

function isKind(v: unknown): v is MemoryKind {
  return typeof v === 'string' && (MEMORY_KINDS as string[]).includes(v)
}

/** A note written by hand without Wren's comment still needs a stable id: derived from its text. */
export function hashId(text: string): string {
  return 'h' + createHash('sha1').update(normalize(text)).digest('hex').slice(0, 7)
}

/** The Markdown the notes are saved as: one note per line, Wren's bookkeeping in a trailing comment. */
export function itemsToMarkdown(items: MemoryItem[]): string {
  const lines = items.map((it) => {
    const meta = [`id=${it.id}`, `kind=${it.kind}`, `src=${it.source}`, `at=${it.createdAt}`, `upd=${it.updatedAt}`]
    if (it.convId) meta.push(`conv=${it.convId}`)
    return `- ${cleanText(it.text)} <!-- wren ${meta.join(' ')} -->`
  })
  return [...HEADER, ...lines, ''].join('\n')
}

/**
 * Reads the notes file back, tolerating hand edits: a bullet without Wren's comment becomes a note
 * the user wrote; headings, blank lines and other comments are skipped; duplicate ids keep the first.
 */
export function parseItems(text: string, fileTime = 0): MemoryItem[] {
  const out: MemoryItem[] = []
  const seen = new Set<string>()
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*[-*+]\s+(.*?)\s*(?:<!--\s*wren\s+(.*?)\s*-->)?\s*$/.exec(raw)
    if (!m) continue
    const body = cleanText(m[1])
    if (!body) continue
    const meta: Record<string, string> = {}
    for (const kv of (m[2] ?? '').split(/\s+/)) {
      const i = kv.indexOf('=')
      if (i > 0) meta[kv.slice(0, i)] = kv.slice(i + 1)
    }
    let id = /^[\w-]{1,40}$/.test(meta.id ?? '') ? meta.id : hashId(body)
    if (seen.has(id)) id = hashId(body + out.length)
    seen.add(id)
    const num = (v: string | undefined): number => (v && /^\d+$/.test(v) ? Number(v) : fileTime)
    out.push({
      id,
      text: body,
      kind: isKind(meta.kind) ? meta.kind : 'other',
      source: meta.src === 'model' ? 'model' : 'user',
      createdAt: num(meta.at),
      updatedAt: num(meta.upd ?? meta.at),
      ...(meta.conv && /^[\w-]+$/.test(meta.conv) ? { convId: meta.conv } : {})
    })
  }
  return out
}

function luhn(digits: string): boolean {
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i])
    if (i % 2 === 1) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
  }
  return sum % 10 === 0
}

export type SensitiveKind = 'key' | 'private-key' | 'card' | 'password' | 'code' | 'seed' | 'random'

export const SENSITIVE_EN: Record<SensitiveKind, string> = {
  key: 'it looks like an API key or access token',
  'private-key': 'it looks like a private key',
  card: 'it looks like a card number',
  password: 'it contains a password',
  code: 'it contains a one-time code',
  seed: 'it mentions a wallet recovery phrase',
  random: 'it contains a long random string that may be a secret'
}

export const SENSITIVE_ZH: Record<SensitiveKind, string> = {
  key: '像是 API Key 或访问令牌',
  'private-key': '像是私钥',
  card: '像是银行卡号',
  password: '里面有密码',
  code: '里面有验证码',
  seed: '提到了钱包助记词',
  random: '有一长串像密钥的随机字符'
}

/**
 * Why a note must not be saved, or null. Memory goes into every later conversation and sits in a
 * plain file, so secrets never go in, whoever asks.
 */
export function sensitiveKind(t: string): SensitiveKind | null {
  if (/(sk-(ant-)?[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|xox[abpr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,})/.test(t)) return 'key'
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(t)) return 'private-key'
  for (const m of t.matchAll(/(?:\d[ -]?){13,19}/g)) {
    const digits = m[0].replace(/\D/g, '')
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return 'card'
  }
  if (/(密码|口令|password|passcode|passwd|pwd)\s*(是|为|[:：=])\s*\S/i.test(t)) return 'password'
  if (/(验证码|动态码|校验码|one[- ]?time code|otp|verification code)\s*(是|为|[:：=])?\s*\d{4,8}/i.test(t)) return 'code'
  if (/(seed phrase|recovery phrase|助记词)/i.test(t)) return 'seed'
  const long = /[A-Za-z0-9+_-]{40,}/.exec(t)?.[0]
  if (long && /\d/.test(long) && /[a-z]/.test(long) && /[A-Z]/.test(long)) return 'random'
  return null
}

function ymd(ms: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * The <memory> block for the system prompt. Rules first (the user's own words win), then notes,
 * newest first until the budget runs out. Returns '' when there is nothing to say.
 */
export function memoryPrompt(view: Pick<MemoryView, 'rules' | 'items'>, budget = PROMPT_BUDGET): string {
  const rules = view.rules.trim()
  if (!rules && !view.items.length) return ''
  const parts: string[] = []
  let left = budget
  if (rules) {
    const r = rules.length > Math.floor(budget / 2) ? rules.slice(0, Math.floor(budget / 2)) + '\n…（规则太长，后面的没放进来）' : rules
    parts.push('## Rules the user wrote', r)
    left -= r.length
  }
  const newest = [...view.items].sort((a, b) => b.updatedAt - a.updatedAt)
  const shown: MemoryItem[] = []
  for (const it of newest) {
    const len = it.text.length + 30
    if (len > left) break
    shown.push(it)
    left -= len
  }
  if (shown.length) {
    parts.push('', '## Notes saved in earlier conversations ([id] (kind, last changed) text)')
    for (const k of MEMORY_KINDS) {
      for (const it of shown.filter((x) => x.kind === k)) parts.push(`- [${it.id}] (${KIND_LABEL[k]}, ${ymd(it.updatedAt)}) ${it.text}`)
    }
  }
  const hidden = view.items.length - shown.length
  if (hidden > 0) parts.push(`(${hidden} older notes are not shown here; merge or delete stale notes when you add new ones.)`)
  return parts.join('\n').trim()
}
