import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ webContents: { fromId: () => null } }))
const { parseKeyCombo, normalizeUrl } = await import('../src/main/browser/controller')

describe('browser key combos and URLs', () => {
  it('parses modifier combos', () => {
    expect(parseKeyCombo('cmd+shift+t')).toEqual({ key: 't', modifiers: ['meta', 'shift'] })
    expect(parseKeyCombo('Enter').key).toBe('Enter')
    expect(parseKeyCombo('ctrl+a').modifiers).toEqual(['control'])
  })

  it('normalises typed addresses', () => {
    expect(normalizeUrl('example.com')).toBe('https://example.com')
    expect(normalizeUrl('http://localhost:3000')).toBe('http://localhost:3000')
    expect(normalizeUrl('什么是 computer use')).toMatch(/^https:\/\/www\.google\.com\/search\?q=/)
  })
})
