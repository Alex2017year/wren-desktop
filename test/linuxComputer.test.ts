// Linux (X11) backend: key chords, xprop/.desktop parsing, and LinuxHelper against a fake xdotool.
import { describe, expect, it } from 'vitest'
import { parseChord, xdotoolChord } from '../src/main/computer/linux/keys'
import { findEntry, parseDesktopEntry, parseWindowIds, parseWindowProps, splitExec } from '../src/main/computer/linux/x11'
import { LinuxHelper, appEnv, isChromiumApp, utf8Env, type Exec } from '../src/main/computer/linux/linuxHelper'

describe('key chords', () => {
  it('maps Mac-style chords to xdotool', () => {
    expect(xdotoolChord(parseChord('cmd+a'))).toBe('ctrl+a')
    expect(xdotoolChord(parseChord('cmd+shift+t'))).toBe('ctrl+shift+t')
    expect(xdotoolChord(parseChord('option+left'))).toBe('alt+Left')
    expect(xdotoolChord(parseChord('return'))).toBe('Return')
    expect(xdotoolChord(parseChord('enter'))).toBe('Return')
    expect(xdotoolChord(parseChord('pagedown'))).toBe('Next')
    expect(xdotoolChord(parseChord('ctrl++'))).toBe('ctrl+plus')
  })
  it('rejects unknown keys and two plain keys', () => {
    expect(() => parseChord('ctrl+nosuchkey')).toThrow()
    expect(() => parseChord('a+b')).toThrow()
  })
})

describe('X11 and .desktop parsing', () => {
  it('reads window ids and properties from xprop', () => {
    expect(parseWindowIds('_NET_CLIENT_LIST(WINDOW): window id # 0x1200003, 0x1400007')).toEqual(['0x1200003', '0x1400007'])
    const p = parseWindowProps([
      '_NET_WM_PID(CARDINAL) = 4321',
      'WM_CLASS(STRING) = "gedit", "Gedit"',
      '_NET_WM_NAME(UTF8_STRING) = "报告.txt - gedit"',
      '_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_NORMAL'
    ].join('\n'))
    expect(p.pid).toBe(4321)
    expect(p.wmClass).toEqual(['gedit', 'Gedit'])
    expect(p.title).toBe('报告.txt - gedit')
  })
  it('parses .desktop files and finds apps by name, alias or Chinese name', () => {
    const ff = parseDesktopEntry('firefox', '[Desktop Entry]\nType=Application\nName=Firefox Web Browser\nName[zh_CN]=火狐浏览器\nExec=firefox %u\n[Desktop Action new]\nName=New Window\nExec=firefox --new-window')!
    const ed = parseDesktopEntry('org.gnome.gedit', '[Desktop Entry]\nType=Application\nName=Text Editor\nExec=gedit %U\nStartupWMClass=gedit')!
    expect(ff.exec).toEqual(['firefox'])
    expect(findEntry([ff, ed], 'Safari')?.id).toBe('firefox')
    expect(findEntry([ff, ed], 'TextEdit')?.id).toBe('org.gnome.gedit')
    expect(findEntry([ff, ed], '火狐')?.id).toBe('firefox')
    expect(findEntry([ff, ed], 'Photoshop')).toBeNull()
    expect(splitExec('"/opt/My App/app" --flag "%f" %U')).toEqual(['/opt/My App/app', '--flag'])
  })
})

describe('environment for helpers and launched apps', () => {
  it('drops Chromium\'s NO_AT_BRIDGE so launched apps stay accessible', () => {
    const env = appEnv({ NO_AT_BRIDGE: '1', DISPLAY: ':0' })
    expect(env.NO_AT_BRIDGE).toBeUndefined()
    expect(env.DISPLAY).toBe(':0')
  })
  it('gives xdotool a UTF-8 locale when the session has none', () => {
    expect(utf8Env({ LANG: 'C' }).LC_ALL).toBe('C.UTF-8')
    const ok = { LANG: 'zh_CN.UTF-8' }
    expect(utf8Env(ok)).toBe(ok)
  })
  it('spots Chromium and Electron installs by their resource packs', () => {
    const files = new Set(['/opt/lark/lark', '/opt/lark/resources.pak', '/usr/bin/gedit'])
    const exists = (p: string) => files.has(p)
    expect(isChromiumApp('/opt/lark/lark', {}, exists)).toBe(true)
    expect(isChromiumApp('lark', { PATH: '/usr/bin:/opt/lark' }, exists)).toBe(true)
    expect(isChromiumApp('/usr/bin/gedit', {}, exists)).toBe(false)
  })
})

describe('LinuxHelper with a fake xdotool', () => {
  function fake(): { helper: LinuxHelper; calls: string[][]; inputs: string[] } {
    const calls: string[][] = []
    const inputs: string[] = []
    let pointer = { x: 10, y: 10 }
    const exec: Exec = async (file, args, opts) => {
      calls.push([file, ...args])
      if (opts?.input !== undefined) inputs.push(opts.input)
      if (file === 'xdotool' && args[0] === 'getmouselocation') return `X=${pointer.x}\nY=${pointer.y}\nSCREEN=0\nWINDOW=1\n`
      if (file === 'xdotool' && args[0] === 'mousemove') pointer = { x: Number(args[1]), y: Number(args[2]) }
      if (file === 'xprop') return '_NET_ACTIVE_WINDOW(WINDOW): window id # 0x0'
      return ''
    }
    const helper = new LinuxHelper({ exec, env: { DISPLAY: ':0', PATH: '/usr/bin:/bin' }, scale: () => 2, sleep: async () => {}, appDirs: [] })
    return { helper, calls, inputs }
  }

  it('converts points to pixels and back', async () => {
    const { helper, calls } = fake()
    const r = await helper.call<{ x: number; y: number }>('click', { x: 100, y: 50, button: 'left', count: 2 })
    expect(calls).toContainEqual(['xdotool', 'mousemove', '200', '100'])
    expect(calls.some((c) => c[1] === 'click' && c.includes('--repeat') && c.includes('2'))).toBe(true)
    expect(r).toEqual({ x: 100, y: 50 })
  })

  it('does not hang when the pointer is already at the target', async () => {
    const { helper, calls } = fake()
    await helper.call('move', { x: 5, y: 5 }) // pointer already at 10,10 px
    expect(calls.filter((c) => c[1] === 'mousemove')).toHaveLength(1)
    expect(calls.some((c) => c.includes('--sync'))).toBe(false)
  })

  it('types line breaks as Return and keeps text off the command line', async () => {
    const { helper, calls, inputs } = fake()
    await helper.call('type', { text: '第一行\n第二行' })
    expect(inputs).toEqual(['第一行', '第二行'])
    expect(calls.filter((c) => c[1] === 'key').map((c) => c[c.length - 1])).toEqual(['Return'])
    expect(calls.flat().join(' ')).not.toContain('第一行')
  })

  it('maps cmd to ctrl for key presses and refuses background input', async () => {
    const { helper, calls } = fake()
    await helper.call('key', { combo: 'cmd+l', repeat: 1 })
    expect(calls.find((c) => c[1] === 'key')?.slice(-1)).toEqual(['ctrl+l'])
    await expect(helper.call('bg_click', { x: 1, y: 1 })).rejects.toThrow(/Background input/)
  })
})
