// Instant commands: a small Chinese and English grammar matched before any model call, so short
// requests like "往下滚" or "下一个标签页" run in milliseconds with no model, network or key.
// Anything longer or task-like ("打开微信给张三发消息") returns null and goes to the agent.
//
// The idea and the English phrasing follow Freefall's instant commands
// (https://github.com/walidboulanouar/freefall, src/freefall/instant.py, MIT License,
// Copyright (c) 2026 Freefall contributors). This is a TypeScript rewrite with a Chinese grammar added.

import { canonicalApp } from './appNames'

export type InstantIntent =
  | { kind: 'scroll'; direction: 'up' | 'down'; amount: number }
  | { kind: 'key'; combo: string; label: string; browserOnly?: boolean }
  | { kind: 'click'; button: 'left' | 'right'; count: 1 | 2 }
  | { kind: 'type'; text: string }
  | { kind: 'open'; app: string }
  | { kind: 'repeat'; scale: number }

/** Scroll amounts in macctl lines (one notch ≈ 3 lines). */
export const NOTCH = 3
export const PAGE = 15
const MAX_NOTCHES = 30
const MAX_PAGES = 10
export const REPEAT_WINDOW_MS = 15000
const MAX_TYPE = 500
const MAX_APP = 40

const POLITE_ZH = /^(?:请你?|麻烦你?|帮我|帮忙|给我|wren[，,\s]*|嘿[，,\s]*wren[，,\s]*)+/i
const POLITE_EN = /^(?:please\s+|hey\s+wren[,\s]+|wren[,\s]+|can you\s+|could you\s+)+/i
const TAIL = /[\s。．.！!？?~～]+$/u
const TAIL_ZH = /(?:吧|一下|下吧|好吗|谢谢)$/u

// Words that make a phrase a task for the agent, not an instant command.
const TASKY_ZH = /然后|并且|而且|之后|接着|再把|给|发|回复|告诉|和|跟|里|中的|上的|找|搜|查|帮|把|如果|关于|设置成|改成/u
const TASKY_EN = /\b(and|then|in|into|on|onto|to|with|for|from|at|about|after|before|until|so|that|which|if)\b|[,;:!?]/i

const CN_NUM: Record<string, number> = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 半: 0.5 }
function num(s: string | undefined): number | undefined {
  if (!s) return undefined
  if (/^\d+$/.test(s)) return Number(s)
  return CN_NUM[s]
}

/** Browsers by the names macOS reports (localizedName), lowercased. */
const BROWSERS = /^(?:google chrome|chrome|chromium|safari|arc|firefox|mozilla firefox|microsoft edge|edge|brave(?: browser)?|opera|vivaldi|orion|zen|zen browser|dia|comet|duckduckgo|sigmaos|wren)(?:\s.*)?$/
export function isBrowser(app: string | undefined | null): boolean {
  return !!app && BROWSERS.test(app.trim().toLowerCase())
}

// Shortcuts by exact phrase only. Browser-only ones mean something else elsewhere
// (⌘R is Reply in Mail, ⌘[ outdents in editors), so they run only when a browser is in front.
const SHORTCUTS: Array<{ re: RegExp; combo: string; label: string; browserOnly?: boolean }> = [
  { re: /^(?:查找|在?(?:本|这个?|当前)页(?:面)?(?:里)?(?:查找|搜索)|打开查找(?:栏)?|find|find on (?:this |the )?page|(?:open|show) (?:the )?find(?: bar)?)$/i, combo: 'cmd+f', label: '查找', browserOnly: true },
  { re: /^(?:返回|后退|退回|回到上一页|上一页面|go back|back|go back a page)$/i, combo: 'cmd+[', label: '返回', browserOnly: true },
  { re: /^(?:前进|go forward)$/i, combo: 'cmd+]', label: '前进', browserOnly: true },
  { re: /^(?:刷新|刷新(?:一下)?(?:这个|当前)?页面|重新加载|reload|refresh|(?:reload|refresh) (?:the|this) page)$/i, combo: 'cmd+r', label: '刷新', browserOnly: true },
  { re: /^(?:(?:打开|开)?(?:一个)?新(?:的)?标签(?:页)?|new tab|open (?:a )?new tab)$/i, combo: 'cmd+t', label: '新标签页', browserOnly: true },
  { re: /^(?:关(?:闭|掉)?(?:这个|当前)?标签(?:页)?|close (?:this |the )?tab)$/i, combo: 'cmd+w', label: '关闭标签页', browserOnly: true },
  { re: /^(?:撤销|撤回(?:刚才的)?操作|undo(?: that| it| this)?)$/i, combo: 'cmd+z', label: '撤销' },
  { re: /^(?:重做|redo)$/i, combo: 'cmd+shift+z', label: '重做' },
  { re: /^(?:(?:切换到|去)?下一?个标签(?:页)?|(?:go to |switch to )?(?:the )?next tab)$/i, combo: 'ctrl+tab', label: '下一个标签页' },
  { re: /^(?:(?:切换到|去)?上一?个标签(?:页)?|(?:go to |switch to )?(?:the )?(?:previous|prev) tab)$/i, combo: 'ctrl+shift+tab', label: '上一个标签页' },
  { re: /^(?:放大|放大(?:一点|一些|页面)|zoom in)$/i, combo: 'cmd+=', label: '放大' },
  { re: /^(?:缩小|缩小(?:一点|一些|页面)|zoom out)$/i, combo: 'cmd+-', label: '缩小' },
  { re: /^(?:复制|copy(?: that| it)?)$/i, combo: 'cmd+c', label: '复制' },
  { re: /^(?:粘贴|paste(?: it)?)$/i, combo: 'cmd+v', label: '粘贴' },
  { re: /^(?:全选|select all)$/i, combo: 'cmd+a', label: '全选' },
  { re: /^(?:切换(?:到上一个)?应用|switch apps?)$/i, combo: 'cmd+tab', label: '切换应用' }
]

const KEY_WORDS: Record<string, string> = {
  回车: 'return', 回车键: 'return', 换行: 'return', enter: 'return', return: 'return',
  空格: 'space', 空格键: 'space', space: 'space', 退格: 'delete', 删除: 'delete', 删除键: 'delete', backspace: 'delete', delete: 'delete',
  tab: 'tab', 制表: 'tab', esc: 'escape', escape: 'escape', 退出键: 'escape',
  上: 'up', 下: 'down', 左: 'left', 右: 'right', up: 'up', down: 'down', left: 'left', right: 'right',
  上箭头: 'up', 下箭头: 'down', 左箭头: 'left', 右箭头: 'right',
  command: 'cmd', cmd: 'cmd', 命令: 'cmd', control: 'ctrl', ctrl: 'ctrl', 控制: 'ctrl',
  option: 'alt', opt: 'alt', alt: 'alt', 选项: 'alt', shift: 'shift', 上档: 'shift', fn: 'fn',
  home: 'home', end: 'end', pageup: 'pageup', pagedown: 'pagedown'
}
const MODIFIERS = new Set(['cmd', 'ctrl', 'alt', 'shift', 'fn'])

/** "command t" / "cmd+shift+t" / "回车" → "cmd+t"; null when it does not read as a key chord. */
export function parseChord(raw: string): string | null {
  const words = raw
    .toLowerCase()
    .replace(/键$/u, '')
    .replace(/[+＋加]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
  if (!words.length || words.length > 5) return null
  const keys: string[] = []
  for (const w of words) {
    const k = KEY_WORDS[w] ?? (/^[a-z0-9]$/.test(w) ? w : /^f([1-9]|1[0-2])$/.test(w) ? w : undefined)
    if (!k) return null
    keys.push(k)
  }
  const main = keys.filter((k) => !MODIFIERS.has(k))
  if (main.length !== 1) return null
  const mods = keys.filter((k) => MODIFIERS.has(k))
  return [...new Set(mods), main[0]].join('+')
}

/** Keys that may send or submit what is typed; the voice bar asks before pressing them. */
export function mightSend(combo: string): boolean {
  return /(^|\+)(return|enter)$/.test(combo)
}

function quoted(s: string): string | null {
  const m = /^["'“‘「『](.*)["'”’」』]$/su.exec(s.trim())
  return m ? m[1] : null
}

export interface MatchContext {
  /** The frontmost app's name, if known. Browser-only shortcuts need a browser in front. */
  app?: string | null
  /** When the last instant scroll ran (ms since epoch); "再来一次" repeats it only within 15 s. */
  lastScrollAt?: number
  now?: number
}

/** The instant command `text` asks for, or null (send it to the agent). */
export function matchInstant(text: string, ctx: MatchContext = {}): InstantIntent | null {
  if (typeof text !== 'string') return null
  let s = text.trim()
  if (!s || s.includes('\n') || s.length > MAX_TYPE + 20) return null
  s = s.replace(POLITE_ZH, '').replace(POLITE_EN, '').trim()

  // Typing: the text is what is in quotes, or the rest when it does not read like a task.
  const typeM = /^(?:输入|打字|打出|键入|type)\s*[:：]?\s*(.+)$/isu.exec(s)
  if (typeM) {
    const rest = typeM[1].replace(TAIL, '').trim()
    const q = quoted(typeM[1].trim())
    const body = q ?? rest
    if (q === null && (TASKY_ZH.test(body) || TASKY_EN.test(body) || /^(?:a|an|the|my|一[段条封个]|回复)/i.test(body))) return null
    if (!body || body.length > MAX_TYPE) return null
    return { kind: 'type', text: body }
  }

  s = s.replace(TAIL, '').replace(TAIL_ZH, '').replace(TAIL, '').trim()
  if (!s) return null
  const low = s.toLowerCase()

  for (const sc of SHORTCUTS) {
    if (sc.re.test(s)) {
      if (sc.browserOnly && !isBrowser(ctx.app)) return null
      return { kind: 'key', combo: sc.combo, label: sc.label, browserOnly: sc.browserOnly }
    }
  }

  // Scrolling, Chinese: 往下滚 / 向下滚动三下 / 下滑 / 往上翻一点 / 下一页 / 往下翻两页.
  let m = /^(?:(?:往|向)?(下|上)(?:滚动?|滑动?|翻|拉))(?:一?(点|点儿|些)|(很多|多一点|一大段)|([一两二三四五六七八九十\d]+)(?:下|次|行)?|([一两二三四五六七八九十半\d]+)(?:个)?(?:页|屏))?$/u.exec(s)
  if (m) {
    const direction = m[1] === '下' ? 'down' : 'up'
    if (m[5]) {
      const n = num(m[5]) ?? 1
      if (n > MAX_PAGES) return null
      return { kind: 'scroll', direction, amount: Math.max(NOTCH, Math.round(n * PAGE)) }
    }
    if (m[4]) {
      const n = num(m[4]) ?? 1
      if (n < 1 || n > MAX_NOTCHES) return null
      return { kind: 'scroll', direction, amount: n * NOTCH }
    }
    if (m[3]) return { kind: 'scroll', direction, amount: 8 * NOTCH }
    if (m[2]) return { kind: 'scroll', direction, amount: 1 * NOTCH }
    return { kind: 'scroll', direction, amount: NOTCH * 2 }
  }
  m = /^(?:滚动?到|翻到)?(下|上)一页$|^(?:翻页|下一屏)$/u.exec(s)
  if (m) return { kind: 'scroll', direction: m[1] === '上' ? 'up' : 'down', amount: PAGE }

  // Scrolling, English.
  m = /^scroll\s+(up|down)(?:\s+(?:by\s+)?(\d{1,3})(?:\s+(?:times|notches|steps|lines))?|\s+(a\s+(?:little\s+)?bit|a\s+little|a\s+lot|more))?$/i.exec(low)
  if (m) {
    const direction = m[1] === 'down' ? 'down' : 'up'
    if (m[2]) {
      const n = Number(m[2])
      if (n < 1 || n > MAX_NOTCHES) return null
      return { kind: 'scroll', direction, amount: n * NOTCH }
    }
    if (m[3]) return { kind: 'scroll', direction, amount: (m[3].includes('lot') ? 8 : m[3] === 'more' ? 2 : 1) * NOTCH }
    return { kind: 'scroll', direction, amount: NOTCH * 2 }
  }
  m = /^(?:scroll|go|move)\s+(up|down)\s+(?:by\s+)?(?:(half)\s+(?:a\s+|of\s+a\s+)?|(a|one|two|three|four|five|\d{1,2})\s+(?:full\s+|whole\s+)?)(?:page|screen)s?$/i.exec(low)
  if (m) {
    const words: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5 }
    const n = m[2] ? 0.5 : words[m[3]] ?? Number(m[3])
    if (!(n > 0) || n > MAX_PAGES) return null
    return { kind: 'scroll', direction: m[1] === 'down' ? 'down' : 'up', amount: Math.max(NOTCH, Math.round(n * PAGE)) }
  }
  m = /^page\s+(up|down)$/i.exec(low)
  if (m) return { kind: 'scroll', direction: m[1] === 'down' ? 'down' : 'up', amount: PAGE }

  // Again: only right after a scroll.
  const recent = ctx.lastScrollAt !== undefined && (ctx.now ?? Date.now()) - ctx.lastScrollAt <= REPEAT_WINDOW_MS
  if (/^(?:再来一次|再来|继续|继续滚|还要|再滚|再翻|again|once more|keep going|keep scrolling|more)$/i.test(s)) return recent ? { kind: 'repeat', scale: 1 } : null
  if (/^(?:再(?:滚|翻|往下|往上)?一点(?:点|儿)?|a little more|a (?:tiny )?bit more)$/i.test(s)) return recent ? { kind: 'repeat', scale: 0.5 } : null

  // Clicking at the pointer.
  if (/^(?:点击|点|点一下|单击|点(?:这里|这儿|那里)|(?:left )?click(?: here| there| it| that)?)$/i.test(s)) return { kind: 'click', button: 'left', count: 1 }
  if (/^(?:双击|double[\s-]?click(?: here| there| it)?)$/i.test(s)) return { kind: 'click', button: 'left', count: 2 }
  if (/^(?:右键|右击|右键点击|right[\s-]?click(?: here| there| it)?)$/i.test(s)) return { kind: 'click', button: 'right', count: 1 }

  // Pressing a key chord.
  m = /^(?:按(?:下|一下)?|press)\s*(?:the\s+)?(.+?)(?:\s*(?:键|key|keys))?$/iu.exec(s)
  if (m) {
    const combo = parseChord(m[1])
    if (combo) return { kind: 'key', combo, label: `按 ${combo}` }
    return null
  }

  // Opening an app by name.
  m = /^(?:打开|启动|开启|切换到|切到|open|launch|switch to)\s*(.+)$/iu.exec(s)
  if (m) {
    const name = m[1]
      .replace(/^(?:the|my)\s+/i, '')
      .replace(/\s*(?:app|application|应用|程序|软件)$/iu, '')
      .trim()
    if (!name || name.length > MAX_APP || name.split(/\s+/).length > 4) return null
    if (TASKY_ZH.test(name) || TASKY_EN.test(name)) return null
    if (/^(?:标签|tab|window|窗口|它|这个|那个|it|this|that|new tab)$/i.test(name)) return null
    if (!/^[\p{L}\p{N} .'&+~-]+$/u.test(name)) return null
    return { kind: 'open', app: canonicalApp(name) }
  }
  return null
}

/** A short Chinese line for the voice bar: what an intent does. */
export function describeIntent(i: InstantIntent): string {
  switch (i.kind) {
    case 'scroll':
      return `${i.direction === 'down' ? '向下' : '向上'}滚动`
    case 'key':
      return i.label
    case 'click':
      return i.button === 'right' ? '右键点击' : i.count === 2 ? '双击' : '点击'
    case 'type':
      return `输入“${i.text.length > 20 ? `${i.text.slice(0, 20)}…` : i.text}”`
    case 'open':
      return `打开 ${i.app}`
    case 'repeat':
      return i.scale < 1 ? '再滚一点' : '再滚一次'
  }
}
