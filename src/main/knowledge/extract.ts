import { inflateRawSync } from 'node:zlib'

export const TEXT_EXT = new Set(['md', 'markdown', 'txt', 'text', 'csv', 'tsv', 'json', 'yaml', 'yml', 'html', 'htm', 'xml', 'log', 'rst', 'org'])
export const DOC_EXT = new Set(['docx'])
/** Recognised but not readable yet: listed as skipped with a reason. */
export const UNSUPPORTED_EXT: Record<string, string> = {
  pdf: 'PDF 还读不了，先另存为 Word 或文本',
  doc: '旧版 .doc 读不了，先另存为 .docx',
  pages: 'Pages 文件读不了，先导出为 Word'
}

export function extOf(path: string): string {
  const m = path.toLowerCase().match(/\.([a-z0-9]+)$/)
  return m ? m[1] : ''
}

/** Turn a file's bytes into plain text. Throws with a short Chinese reason when it can't. */
export function extractText(path: string, buf: Buffer): string {
  const ext = extOf(path)
  if (DOC_EXT.has(ext)) return docxText(buf)
  if (ext === 'html' || ext === 'htm' || ext === 'xml') return htmlText(buf.toString('utf8'))
  if (TEXT_EXT.has(ext)) {
    if (buf.subarray(0, 8000).includes(0)) throw new Error('看起来不是文本文件')
    return buf.toString('utf8').replace(/^﻿/, '')
  }
  throw new Error(UNSUPPORTED_EXT[ext] ?? '不支持这种文件')
}

export function htmlText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, '')
      .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6])\s*\/?>/gi, '\n')
      .replace(/<h([1-6])[^>]*>/gi, (_m, n: string) => `\n${'#'.repeat(Number(n))} `)
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
}

/** Read one entry of a zip file (stored or deflated), found through the central directory. */
export function zipEntry(buf: Buffer, name: string): Buffer | null {
  // End of central directory record: last 22..65557 bytes.
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('文件已损坏，读不出内容')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break
    const method = buf.readUInt16LE(p + 10)
    const compSize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const entryName = buf.toString('utf8', p + 46, p + 46 + nameLen)
    if (entryName === name) {
      if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('文件已损坏，读不出内容')
      const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
      const data = buf.subarray(dataStart, dataStart + compSize)
      if (method === 0) return Buffer.from(data)
      if (method === 8) return inflateRawSync(data, { maxOutputLength: 64 * 1024 * 1024 })
      throw new Error('文件用了不支持的压缩方式')
    }
    p += 46 + nameLen + extraLen + commentLen
  }
  return null
}

/** Word (.docx): paragraphs of word/document.xml; Heading styles become markdown headings. */
export function docxText(buf: Buffer): string {
  const xml = zipEntry(buf, 'word/document.xml')
  if (!xml) throw new Error('不是有效的 Word 文件')
  const body = xml.toString('utf8')
  const paras: string[] = []
  for (const m of body.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const p = m[0]
    const style = p.match(/<w:pStyle w:val="([^"]+)"/)?.[1] ?? ''
    const text = decodeEntities(
      [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)]
        .map((x) => (x[0].startsWith('<w:tab') ? '\t' : x[0].startsWith('<w:br') ? '\n' : x[1]))
        .join('')
    )
    const level = style.match(/^(?:Heading|heading|标题)\s*(\d)$/)?.[1] ?? (style === 'Title' ? '1' : '')
    paras.push(level && text.trim() ? `${'#'.repeat(Number(level))} ${text.trim()}` : text)
  }
  // Blank line between paragraphs so chunking keeps them apart.
  return paras.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
}
