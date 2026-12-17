import type { ChatMessage, Part, ToolResultContent } from '@shared/types'

export const OLD_SCREENSHOT_NOTE = '[Older screenshot removed to save context. Take a new screenshot if you need to see the screen.]'

/**
 * Screenshots the model needs: the latest few. Every computer step adds one, and keeping them
 * all makes each request bigger and slower than the last (a 30-step task sends 30 screenshots
 * on its final turn). Skydive keeps only the live frame and pulls older ones on demand; here we
 * keep the newest `keep` screenshots in tool results and replace older ones with a short note.
 *
 * Removal happens in steps of `chunk`, so the request prefix stays the same for a few turns and
 * prompt caching keeps working. Images the user attached are never touched. The stored
 * conversation is not changed: this returns the copy that is sent.
 */
export function pruneOldScreenshots(messages: ChatMessage[], keep = 3, chunk = 3): ChatMessage[] {
  let total = 0
  for (const m of messages) for (const p of m.parts) if (p.type === 'tool_result') total += p.content.filter((c) => c.type === 'image').length
  if (total <= keep) return messages
  // Remove a multiple of `chunk`, never leaving fewer than `keep`.
  const remove = Math.floor((total - keep) / chunk) * chunk
  if (remove <= 0) return messages
  let left = remove
  return messages.map((m) => {
    if (left <= 0 || !m.parts.some((p) => p.type === 'tool_result' && p.content.some((c) => c.type === 'image'))) return m
    const parts: Part[] = m.parts.map((p) => {
      if (left <= 0 || p.type !== 'tool_result' || !p.content.some((c) => c.type === 'image')) return p
      const content: ToolResultContent[] = []
      for (const c of p.content) {
        if (c.type === 'image' && left > 0) {
          left--
          if (!content.some((x) => x.type === 'text' && x.text === OLD_SCREENSHOT_NOTE)) content.push({ type: 'text', text: OLD_SCREENSHOT_NOTE })
        } else content.push(c)
      }
      return { ...p, content }
    })
    return { ...m, parts }
  })
}

/** Count of screenshots a request would carry (for tests and measurement). */
export function countToolImages(messages: ChatMessage[]): number {
  let n = 0
  for (const m of messages) for (const p of m.parts) if (p.type === 'tool_result') n += p.content.filter((c) => c.type === 'image').length
  return n
}
