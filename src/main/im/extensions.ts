import type { ImExtension, ImSelectors } from '@shared/types'

/**
 * Built-in IM extensions. Selectors are best-effort: these web apps change their markup often, so
 * every list has fallbacks, and anyone can override them with a custom extension in the app.
 */
export const BUILTIN_EXTENSIONS: Omit<ImExtension, 'enabled'>[] = [
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    glyph: 'W',
    color: '#25a35a',
    homeUrl: 'https://web.whatsapp.com/',
    hosts: ['web.whatsapp.com'],
    builtin: true,
    selectors: {
      chatTitle: ['#main header span[dir="auto"][title]', '#main header span[dir="auto"]'],
      message: ['#main div[role="row"]', '#main .message-in, #main .message-out'],
      text: ['span.selectable-text', '.copyable-text span[dir]', '.copyable-text'],
      outgoing: ['.message-out'],
      time: ['span[data-testid="msg-meta"]', 'div[data-pre-plain-text]'],
      input: ['#main footer div[contenteditable="true"]', 'footer div[contenteditable="true"][role="textbox"]'],
      prePlainText: true
    }
  },
  {
    id: 'telegram',
    name: 'Telegram',
    glyph: 'T',
    color: '#2a9ee0',
    homeUrl: 'https://web.telegram.org/k/',
    hosts: ['web.telegram.org'],
    builtin: true,
    note: '支持 Telegram Web K 和 A 两个版本',
    selectors: {
      chatTitle: ['.chat-info .person .peer-title', '.chat-info .peer-title', '.ChatInfo .fullName', '.ChatInfo h3'],
      message: ['.bubbles .bubble[data-mid]', '.messages-container .Message', '.message-list-item'],
      text: ['.translatable-message', '.message .text-content', '.text-content', '.message'],
      sender: ['.name .peer-title', '.colored-name', '.message-title-name', '.sender-title'],
      time: ['.time-inner', '.message-time', '.time'],
      outgoing: ['.is-out', '.own'],
      input: ['.input-message-input[contenteditable="true"]', '#editable-message-text', 'div[contenteditable="true"].form-control']
    }
  },
  {
    id: 'slack',
    name: 'Slack',
    glyph: 'S',
    color: '#5b2c83',
    homeUrl: 'https://app.slack.com/client',
    hosts: ['app.slack.com'],
    builtin: true,
    selectors: {
      chatTitle: ['[data-qa="channel_name"]', '.p-view_header__channel_title', '.p-view_header__text'],
      message: ['.p-workspace__primary_view [data-qa="message_container"]', '[data-qa="virtual-list-item"] .c-message_kit__background'],
      text: ['[data-qa="message-text"]', '.p-rich_text_section', '.c-message__body'],
      sender: ['[data-qa="message_sender_name"]', '.c-message__sender_button'],
      time: ['.c-timestamp__label', 'a.c-timestamp'],
      input: [
        '.p-workspace__primary_view [data-qa="message_input"] .ql-editor',
        '[data-qa="message_input"] [contenteditable="true"]',
        '.ql-editor[contenteditable="true"]'
      ]
    }
  },
  {
    id: 'discord',
    name: 'Discord',
    glyph: 'D',
    color: '#5865f2',
    homeUrl: 'https://discord.com/app',
    hosts: ['discord.com'],
    builtin: true,
    selectors: {
      chatTitle: ['section[aria-label] h1', 'h1[class*="title"]', '[class*="titleWrapper"] h1', 'title'],
      message: ['li[id^="chat-messages-"]'],
      text: ['[id^="message-content-"]'],
      sender: ['[id^="message-username-"] span', 'h3 span[class*="username"]'],
      time: ['time'],
      input: ['div[role="textbox"][contenteditable="true"]']
    }
  },
  {
    id: 'feishu',
    name: '飞书',
    glyph: '飞',
    color: '#3370ff',
    homeUrl: 'https://www.feishu.cn/messenger/',
    hosts: ['feishu.cn', 'larksuite.com'],
    builtin: true,
    note: '用通用读取方式，准确度一般；可以在「IM 扩展」里填写选择器改进'
  }
]

/**
 * Runs inside the IM page. Reads the open chat with the given selectors (or heuristics when there
 * are none) and keeps the result in window.__wrenIM, updated on DOM changes, so the main process
 * can poll it cheaply. Plain JS: it is sent with executeJavaScript.
 */
const READER = String.raw`
function wrenImRead(cfg) {
  const MAX = 60
  const txt = (el) => (el ? (el.innerText !== undefined ? el.innerText : el.textContent || '') : '').replace(/‎|‏/g, '').trim()
  const visible = (el) => {
    if (!el || !el.getClientRects) return false
    if (!el.getClientRects().length) return false
    const st = getComputedStyle(el)
    return st.visibility !== 'hidden' && st.display !== 'none'
  }
  const first = (root, sels) => {
    for (const s of sels || []) {
      try {
        const el = root.querySelector(s)
        if (el) return el
      } catch (e) {}
    }
    return null
  }
  const all = (sels) => {
    for (const s of sels || []) {
      try {
        const els = [...document.querySelectorAll(s)]
        if (els.length) return els
      } catch (e) {}
    }
    return []
  }
  const matchesAny = (el, sels) =>
    (sels || []).some((s) => {
      try {
        return el.matches(s) || !!el.closest(s) || !!el.querySelector(s)
      } catch (e) {
        return false
      }
    })
  const findInput = (sels) => {
    for (const s of sels || []) {
      try {
        const els = [...document.querySelectorAll(s)].filter(visible)
        if (els.length) return els[els.length - 1]
      } catch (e) {}
    }
    return null
  }

  if (!cfg) {
    // Generic reader. The chat log is an ARIA log, else the scrollable region with the most text,
    // else the element with the most children whose class says "message".
    const MSG = /(^|[-_\s])(message|msg|chat-?item|bubble|post)s?($|[-_\s])/i
    const cls = (el) => (typeof el.className === 'string' ? el.className : '')
    let log = document.querySelector('[role="log"]') ||
      [...document.querySelectorAll('div,ul,ol,section,main')]
        .filter((el) => el.scrollHeight > el.clientHeight + 40 && el.clientHeight > 200 && visible(el))
        .sort((a, b) => txt(b).length - txt(a).length)[0]
    if (!log) {
      let best = null
      let bestCount = 1
      for (const el of document.querySelectorAll('div,ul,ol,section,main')) {
        const n = [...el.children].filter((c) => MSG.test(cls(c)) && txt(c)).length
        if (n > bestCount) {
          best = el
          bestCount = n
        }
      }
      log = best
    }
    const rows = log ? [...log.children].flatMap((c) => (c.children.length === 1 && c.firstElementChild.children.length > 1 ? [...c.firstElementChild.children] : [c])) : []
    const NAME = /(author|sender|user-?name|display-?name|nickname|from)/i
    const messages = rows
      .filter((r) => visible(r))
      .map((r) => {
        const nameEl = [...r.querySelectorAll('*')].find((e) => NAME.test(cls(e)) && txt(e) && txt(e).length < 60)
        const sender = nameEl ? txt(nameEl) : ''
        let text = txt(r)
        if (sender && text.startsWith(sender)) text = text.slice(sender.length).trim()
        return { sender, text, direction: 'unknown' }
      })
      .filter((m) => m.text && m.text.length < 4000)
      .slice(-MAX)
      .map((m) => ({ ...m, text: m.text.slice(0, 2000) }))
    const inputs = [...document.querySelectorAll('[contenteditable="true"],textarea')].filter(visible)
    const heading = document.querySelector('header h1, header h2, [role="banner"] h1')
    return { chatTitle: heading ? txt(heading) : document.title, messages, inputFound: inputs.length > 0 }
  }

  const titleEl = first(document, cfg.chatTitle)
  const chatTitle = titleEl ? (titleEl.getAttribute('title') || txt(titleEl)) : document.title
  const rows = all(cfg.message).slice(-MAX)
  const messages = []
  let lastSender = ''
  for (const row of rows) {
    let text = txt(first(row, cfg.text))
    if (!text) {
      const img = row.querySelector('img[alt]:not([alt=""])')
      text = img ? '[图片] ' + img.getAttribute('alt') : ''
    }
    if (!text) continue
    let sender = txt(first(row, cfg.sender))
    let time = txt(first(row, cfg.time))
    if (cfg.prePlainText) {
      const pp = row.querySelector('[data-pre-plain-text]')
      const m = pp && pp.getAttribute('data-pre-plain-text').match(/^\[([^\]]+)\]\s*(.*?):\s*$/)
      if (m) {
        time = m[1]
        sender = m[2]
      }
    }
    const out = matchesAny(row, cfg.outgoing)
    if (out) sender = '我'
    else if (sender) lastSender = sender
    else sender = lastSender
    messages.push({ sender, text: text.slice(0, 2000), time: time || undefined, direction: cfg.outgoing && cfg.outgoing.length ? (out ? 'out' : 'in') : 'unknown' })
  }
  return { chatTitle: (chatTitle || '').slice(0, 200), messages, inputFound: !!findInput(cfg.input) }
}`

export function watcherScript(key: string, selectors: ImSelectors | undefined): string {
  return `(() => {
  ${READER}
  const KEY = ${JSON.stringify(key)}
  const cfg = ${JSON.stringify(selectors ?? null)}
  if (window.__wrenIM && window.__wrenIM.key === KEY) { window.__wrenIM.refresh(); return 'present' }
  if (window.__wrenIM && window.__wrenIM.observer) window.__wrenIM.observer.disconnect()
  const state = { key: KEY, version: 0, snap: null, sig: '', error: '' }
  state.refresh = () => {
    try {
      const s = wrenImRead(cfg)
      const sig = JSON.stringify(s)
      if (sig !== state.sig) { state.sig = sig; state.snap = s; state.version++ }
      state.error = ''
    } catch (e) { state.error = String(e && e.message || e) }
  }
  let t = null
  state.observer = new MutationObserver(() => { clearTimeout(t); t = setTimeout(state.refresh, 300) })
  state.observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true })
  window.__wrenIM = state
  state.refresh()
  return 'installed'
})()`
}

/** Returns the snapshot only when it changed since `version`. */
export function pollScript(version: number): string {
  return `(() => { const s = window.__wrenIM; if (!s) return null; return s.version !== ${version} ? { v: s.version, snap: s.snap, error: s.error } : { v: s.version, error: s.error } })()`
}

/** Focus the chat input and put the caret at the end (or select everything, to replace it). */
export function focusInputScript(selectors: ImSelectors | undefined, replace: boolean): string {
  return `(() => {
  const sels = ${JSON.stringify(selectors?.input ?? [])}
  const visible = (el) => el && el.getClientRects().length > 0
  let el = null
  for (const s of sels) { try { const els = [...document.querySelectorAll(s)].filter(visible); if (els.length) { el = els[els.length - 1]; break } } catch (e) {} }
  if (!el) {
    const a = document.activeElement
    if (a && (a.isContentEditable || a.tagName === 'TEXTAREA')) el = a
    else el = [...document.querySelectorAll('[contenteditable="true"],textarea')].filter(visible).pop() || null
  }
  if (!el) return { error: '没有找到聊天输入框。先在右侧打开一个聊天。' }
  el.focus()
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    if (${replace}) el.select(); else el.setSelectionRange(el.value.length, el.value.length)
  } else {
    const r = document.createRange()
    r.selectNodeContents(el)
    if (!${replace}) r.collapse(false)
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r)
  }
  const existing = (el.value !== undefined ? el.value : el.innerText || '').trim()
  return { ok: true, existing: existing.slice(0, 200) }
})()`
}

export function inputTextScript(selectors: ImSelectors | undefined): string {
  return `(() => {
  const sels = ${JSON.stringify(selectors?.input ?? [])}
  const visible = (e) => e && e.getClientRects().length > 0
  const editable = (e) => e && (e.isContentEditable || e.tagName === 'TEXTAREA' || e.tagName === 'INPUT')
  let el = null
  for (const s of sels) { try { el = [...document.querySelectorAll(s)].filter(visible).pop(); if (el) break } catch (e) {} }
  if (!el) {
    const a = document.activeElement
    el = editable(a) ? a : [...document.querySelectorAll('[contenteditable="true"],textarea')].filter(visible).pop() || null
  }
  return el ? (el.value !== undefined ? el.value : el.innerText || '') : ''
})()`
}

export function hostMatches(url: string, hosts: string[]): boolean {
  let h: string
  try {
    h = new URL(url).hostname
  } catch {
    return false
  }
  return hosts.some((x) => h === x || h.endsWith(`.${x}`))
}
