import { describe, expect, it } from 'vitest'
import { parseSuggestions } from '../src/main/im/suggest'
import { imChatText } from '../src/main/im/format'
import { hostMatches, BUILTIN_EXTENSIONS } from '../src/main/im/extensions'

describe('IM', () => {
  it('formats the chat with the user marked', () => {
    const t = imChatText({
      app: 'WhatsApp',
      chatTitle: 'Maya "M" Chen',
      capturedAt: 0,
      messages: [
        { sender: 'Maya', text: 'Friday?', direction: 'in', time: '09:12' },
        { sender: '我', text: 'Yes', direction: 'out' }
      ]
    })
    expect(t).toContain('<im_chat app="WhatsApp" chat="Maya \'M\' Chen"')
    expect(t).toContain('[09:12] Maya: Friday?')
    expect(t).toContain('我（用户本人）: Yes')
  })

  it('parses suggestions from JSON or lines', () => {
    expect(parseSuggestions('Here:\n["好的", "稍等，我看一下"]')).toEqual(['好的', '稍等，我看一下'])
    expect(parseSuggestions('1. Sure\n2. Later\n3. No\n4. extra')).toEqual(['Sure', 'Later', 'No'])
  })

  it('matches hosts of built-in extensions', () => {
    const wa = BUILTIN_EXTENSIONS.find((e) => e.id === 'whatsapp')!
    expect(hostMatches('https://web.whatsapp.com/', wa.hosts)).toBe(true)
    expect(hostMatches('https://evil-whatsapp.com/', wa.hosts)).toBe(false)
    const slack = BUILTIN_EXTENSIONS.find((e) => e.id === 'slack')!
    expect(hostMatches('https://app.slack.com/client/T1/C1', slack.hosts)).toBe(true)
  })
})
