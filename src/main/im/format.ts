import type { ImMessage } from '@shared/types'

/** The chat as the model sees it. Outgoing lines are the user's own. */
export function imChatText(
  c: { app: string; chatTitle: string; messages: ImMessage[]; capturedAt: number },
  limit = 40
): string {
  const lines = c.messages.slice(-limit).map((m) => {
    const who = m.direction === 'out' ? '我（用户本人）' : m.sender || '对方'
    return `${m.time ? `[${m.time}] ` : ''}${who}: ${m.text}`
  })
  return [
    `<im_chat app="${attr(c.app)}" chat="${attr(c.chatTitle)}" captured="${new Date(c.capturedAt).toLocaleString()}">`,
    lines.length ? lines.join('\n') : '(没有读到消息)',
    '</im_chat>'
  ].join('\n')
}

function attr(s: string): string {
  return s.replace(/"/g, "'").replace(/\n/g, ' ')
}

/** Identifies a message within a chat. */
export const messageKey = (m: ImMessage): string => `${m.sender}|${m.time ?? ''}|${m.text}`
