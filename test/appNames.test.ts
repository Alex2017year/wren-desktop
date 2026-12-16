import { describe, expect, it } from 'vitest'
import { canonicalApp } from '../src/main/voice/appNames'
import { matchInstant } from '../src/main/voice/instant'

describe('app names people say', () => {
  it('maps Chinese and generic names to the app macOS knows', () => {
    expect(canonicalApp('文件夹')).toBe('Finder')
    expect(canonicalApp('访达')).toBe('Finder')
    expect(canonicalApp('finder')).toBe('Finder')
    expect(canonicalApp('系统设置')).toBe('System Settings')
    expect(canonicalApp('计算器')).toBe('Calculator')
    expect(canonicalApp('Safari')).toBe('Safari')
  })
  it('opens Finder for 打开文件夹', () => {
    expect(matchInstant('打开文件夹')).toEqual({ kind: 'open', app: 'Finder' })
    expect(matchInstant('打开 finder')).toEqual({ kind: 'open', app: 'Finder' })
  })
})
