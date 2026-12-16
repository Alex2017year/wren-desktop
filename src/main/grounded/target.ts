import type { GroundedTarget, ImSnapshot, TargetCheck } from '@shared/types'
import { messageKey } from '../im/format'

const KEYS = 5

export function targetOf(snap: ImSnapshot): GroundedTarget {
  return { tabId: snap.tabId, app: snap.app, chatTitle: snap.chatTitle, lastKeys: snap.messages.slice(-KEYS).map(messageKey) }
}

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim()

/**
 * Is the chat that is open now still the one the draft was written for, and is the input box
 * still Wren's to fill? Run right before every insert, on a fresh read of the page.
 *
 * @param lastInserted what Wren itself last put into this tab's input box, if anything
 */
export function checkTarget(target: GroundedTarget, snap: ImSnapshot | null, inputText: string, lastInserted = ''): TargetCheck {
  const base = { chatTitle: snap?.chatTitle ?? '', newMessages: [], inputText }
  if (!snap) return { ...base, status: 'gone', text: '这个 IM 标签页已经关了，草稿没法插入。' }

  const keys = snap.messages.map(messageKey)
  let last = -1
  for (const k of target.lastKeys) last = Math.max(last, keys.lastIndexOf(k))
  const titleChanged = !!target.chatTitle && !!snap.chatTitle && clean(target.chatTitle) !== clean(snap.chatTitle)
  const lostTrack = target.lastKeys.length > 0 && snap.messages.length > 0 && last < 0
  if (titleChanged)
    return { ...base, status: 'switched', text: `现在打开的是「${snap.chatTitle}」，这份草稿是写给「${target.chatTitle}」的。` }
  if (lostTrack)
    return { ...base, status: 'switched', text: '看不到生成草稿时的那几条消息，没法确认还是同一个会话。' }

  const newMessages = last >= 0 ? snap.messages.slice(last + 1) : []
  if (newMessages.length) {
    const theirs = newMessages.filter((m) => m.direction !== 'out').length
    const mine = newMessages.length - theirs
    const what = [theirs ? `对方又发了 ${theirs} 条` : '', mine ? `你自己发了 ${mine} 条` : ''].filter(Boolean).join('，')
    return { ...base, newMessages, status: 'new-messages', text: `生成草稿之后${what}，草稿可能已经不合适。` }
  }

  const now = clean(inputText)
  if (now && now !== clean(lastInserted))
    return { ...base, status: 'taken-over', text: '输入框里有你自己打的字。要替换、接在后面，还是先不插入？' }

  return { ...base, status: 'ok', text: '还是同一个会话，可以插入。' }
}
