import { describe, expect, it } from 'vitest'
import { describeIntent, matchInstant, mightSend, NOTCH, PAGE, parseChord } from '../src/main/voice/instant'

describe('matchInstant (voice instant commands)', () => {
  it('scrolls from Chinese and English phrases', () => {
    expect(matchInstant('往下滚')).toEqual({ kind: 'scroll', direction: 'down', amount: NOTCH * 2 })
    expect(matchInstant('请帮我往上滚动三下吧')).toEqual({ kind: 'scroll', direction: 'up', amount: 3 * NOTCH })
    expect(matchInstant('往下翻两页')).toEqual({ kind: 'scroll', direction: 'down', amount: 2 * PAGE })
    expect(matchInstant('下一页')).toEqual({ kind: 'scroll', direction: 'down', amount: PAGE })
    expect(matchInstant('Scroll down 4.')).toEqual({ kind: 'scroll', direction: 'down', amount: 4 * NOTCH })
    expect(matchInstant('page up')).toEqual({ kind: 'scroll', direction: 'up', amount: PAGE })
    expect(matchInstant('往下滚一百下')).toBeNull()
  })

  it('leaves real tasks to the agent', () => {
    expect(matchInstant('帮我把这封邮件回复一下')).toBeNull()
    expect(matchInstant('打开 Safari 然后搜索天气')).toBeNull()
    expect(matchInstant('open the settings and turn on bluetooth')).toBeNull()
    expect(matchInstant('输入一段自我介绍')).toBeNull()
    expect(matchInstant('')).toBeNull()
  })

  it('gates browser-only shortcuts on a browser in front', () => {
    expect(matchInstant('刷新', { app: 'Finder' })).toBeNull()
    expect(matchInstant('刷新', { app: 'Google Chrome' })).toMatchObject({ kind: 'key', combo: 'cmd+r', browserOnly: true })
    expect(matchInstant('撤销', { app: 'Finder' })).toMatchObject({ kind: 'key', combo: 'cmd+z' })
  })

  it('repeats a scroll only within the repeat window', () => {
    expect(matchInstant('再来一次', { lastScrollAt: 1000, now: 5000 })).toEqual({ kind: 'repeat', scale: 1 })
    expect(matchInstant('再来一次', { lastScrollAt: 1000, now: 60000 })).toBeNull()
    expect(matchInstant('再来一次')).toBeNull()
  })

  it('clicks, types, presses keys and opens apps', () => {
    expect(matchInstant('双击')).toEqual({ kind: 'click', button: 'left', count: 2 })
    expect(matchInstant('右键')).toEqual({ kind: 'click', button: 'right', count: 1 })
    expect(matchInstant('输入 “你好，明天见”')).toEqual({ kind: 'type', text: '你好，明天见' })
    expect(matchInstant('按 command t')).toMatchObject({ kind: 'key', combo: 'cmd+t' })
    expect(matchInstant('打开 Safari')).toEqual({ kind: 'open', app: 'Safari' })
    expect(matchInstant('open slack app')).toEqual({ kind: 'open', app: 'slack' })
  })

  it('flags chords that could send a message', () => {
    expect(parseChord('回车')).toBe('return')
    expect(mightSend('return')).toBe(true)
    expect(mightSend('cmd+return')).toBe(true)
    expect(mightSend('cmd+t')).toBe(false)
    expect(describeIntent({ kind: 'scroll', direction: 'down', amount: 6 })).toContain('向下')
  })
})
