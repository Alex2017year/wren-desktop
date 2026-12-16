import { tokenize } from '../knowledge/chunk'

const STOP = new Set(['帮我', '一下', '一个', '这个', '那个', '我们', '你们', '可以', '需要', '请你', '麻烦', '看看', 'please', 'the', 'and', 'for', 'with', 'this', 'that'])

/** Words that carry meaning: Latin words, numbers-free, and CJK pairs (single characters are too common). */
export function keyTerms(text: string): Set<string> {
  const out = new Set<string>()
  for (const t of tokenize(text)) {
    if (STOP.has(t)) continue
    if (/^[㐀-鿿豈-﫿]$/.test(t)) continue
    if (/^\d+([._-]\d+)*$/.test(t)) continue
    out.add(t)
  }
  return out
}

/** How much of `phrase` shows up in `text`, from 0 to 1. Short phrases need every word. */
export function coverage(phrase: string, text: string | Set<string>): number {
  const p = keyTerms(phrase)
  if (!p.size) return 0
  const t = typeof text === 'string' ? keyTerms(text) : text
  let hit = 0
  for (const w of p) if (t.has(w)) hit++
  return hit / p.size
}

/** Dice similarity of two texts' key terms, from 0 to 1. */
export function similarity(a: string, b: string): number {
  const x = keyTerms(a)
  const y = keyTerms(b)
  if (!x.size || !y.size) return 0
  let both = 0
  for (const w of x) if (y.has(w)) both++
  return (2 * both) / (x.size + y.size)
}

/** Score a saved SOP against what the user is typing: the best-covered title or trigger phrase. */
export function phraseScore(phrases: string[], text: string): number {
  const t = keyTerms(text)
  let best = 0
  for (const ph of phrases) {
    const n = keyTerms(ph).size
    if (n < 2) continue
    best = Math.max(best, coverage(ph, t))
  }
  return best
}
