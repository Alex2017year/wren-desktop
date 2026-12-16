import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { WebviewTag } from 'electron'
import type { Attachment, BrowserHistoryEntry, BrowserTabInfo, ImExtension, ImSnapshot, ImSuggestions, ImTabState, SopEntry } from '@shared/types'
import { uid } from '../util'
import { GroundedPanel } from './GroundedPanel'
import { DeckPanel } from './DeckPanel'
import { SopPanel } from './SopPanel'
import {
  IconArrowUp,
  IconChat,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconCollapse,
  IconExpand,
  IconGlobe,
  IconInsert,
  IconMore,
  IconOpenOut,
  IconPage,
  IconPanelRight,
  IconPlus,
  IconReload,
  IconSearch,
  IconSparkle,
  IconStop,
  IconTarget,
  IconX
} from './icons'

interface Tab {
  id: string
  kind: 'new' | 'web' | 'im' | 'deck' | 'sop'
  /** First URL; later navigation happens inside the webview. */
  src: string
  url: string
  title: string
  favicon?: string
  extensionId?: string
}

export interface RightPanelHandle {
  openIm: (ext: ImExtension) => void
  openUrl: (url: string, newTab?: boolean) => string
  focusTab: (id: string) => void
  openDeck: () => void
  /** Opens the SOP page; with summarize, starts a summary of the open conversation. */
  openSop: (summarize?: boolean) => void
}

const NEW_TAB = (): Tab => ({ id: uid(), kind: 'new', src: '', url: '', title: '新标签页' })

export function toUrl(v: string): string {
  const s = v.trim()
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || s === 'about:blank') return s
  if (/^[^\s]+\.[^\s]{2,}(\/.*)?$/.test(s) || /^localhost(:\d+)?/.test(s)) return `https://${s}`
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`
}

/**
 * Right panel, in the style of the ChatGPT Mac app's side panel: tabs, a new-tab page with search
 * and tiles, web pages Wren can drive, and chat apps (WhatsApp, Telegram…) Wren reads and helps answer.
 */
export const RightPanel = forwardRef<
  RightPanelHandle,
  {
    expanded: boolean
    onClose: () => void
    onToggleExpand: () => void
    onRequestOpen: () => void
    imExtensions: ImExtension[]
    imSnapshots: Record<string, ImSnapshot>
    imStates: Record<string, ImTabState>
    suggestions: Record<string, ImSuggestions>
    onAttach: (a: Attachment) => void
    onUseChat: (tabId: string) => void
    onManageIm: () => void
    onActiveImTab: (tabId: string | null) => void
    conv: { id: string; title: string } | null
    onUseSop: (entry: SopEntry, text: string) => void
    /** Full-screen view: the floating box sends to the open conversation. */
    onAsk: (text: string) => void
    onStop: () => void
    peek: AskPeek
  }
>(function RightPanel(props, ref) {
  const [sopRequest, setSopRequest] = useState(0)
  const [tabs, setTabs] = useState<Tab[]>(() => [NEW_TAB()])
  const [active, setActive] = useState<string>(() => tabs[0].id)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activeRef = useRef(active)
  activeRef.current = active

  const update = useCallback((id: string, patch: Partial<Tab>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t))), [])

  const openUrl = useCallback(
    (url: string, newTab = false): string => {
      const cur = tabsRef.current.find((t) => t.id === activeRef.current)
      const target = toUrl(url)
      props.onRequestOpen()
      if (!newTab && cur?.kind === 'new') {
        update(cur.id, { kind: 'web', src: target, url: target, title: target })
        return cur.id
      }
      const t: Tab = { id: uid(), kind: 'web', src: target, url: target, title: target }
      setTabs((ts) => [...ts, t])
      setActive(t.id)
      return t.id
    },
    [props, update]
  )

  const openDeck = useCallback((): void => {
    const existing = tabsRef.current.find((t) => t.kind === 'deck')
    if (existing) return setActive(existing.id)
    const cur = tabsRef.current.find((t) => t.id === activeRef.current)
    const t: Tab = { id: cur?.kind === 'new' ? cur.id : uid(), kind: 'deck', src: '', url: '', title: '更新 PPT' }
    if (cur?.kind === 'new') setTabs((ts) => ts.map((x) => (x.id === cur.id ? t : x)))
    else setTabs((ts) => [...ts, t])
    setActive(t.id)
  }, [])

  const openSop = useCallback((summarize = false): void => {
    if (summarize) setSopRequest((n) => n + 1)
    const existing = tabsRef.current.find((t) => t.kind === 'sop')
    if (existing) return setActive(existing.id)
    const cur = tabsRef.current.find((t) => t.id === activeRef.current)
    const t: Tab = { id: cur?.kind === 'new' ? cur.id : uid(), kind: 'sop', src: '', url: '', title: 'SOP' }
    if (cur?.kind === 'new') setTabs((ts) => ts.map((x) => (x.id === cur.id ? t : x)))
    else setTabs((ts) => [...ts, t])
    setActive(t.id)
  }, [])

  const openIm = useCallback(
    (ext: ImExtension) => {
      props.onRequestOpen()
      const existing = tabsRef.current.find((t) => t.kind === 'im' && t.extensionId === ext.id)
      if (existing) return setActive(existing.id)
      const cur = tabsRef.current.find((t) => t.id === activeRef.current)
      const t: Tab = { id: cur?.kind === 'new' ? cur.id : uid(), kind: 'im', src: ext.homeUrl, url: ext.homeUrl, title: ext.name, extensionId: ext.id }
      if (cur?.kind === 'new') setTabs((ts) => ts.map((x) => (x.id === cur.id ? t : x)))
      else setTabs((ts) => [...ts, t])
      setActive(t.id)
    },
    [props]
  )

  const close = useCallback((id: string) => {
    const ts = tabsRef.current
    const i = ts.findIndex((t) => t.id === id)
    if (i < 0) return
    void window.wren.browser.detach(id)
    const rest = ts.filter((t) => t.id !== id)
    const next = rest.length ? rest : [NEW_TAB()]
    setTabs(next)
    if (activeRef.current === id) setActive(next[Math.min(i, next.length - 1)].id)
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      openIm,
      openUrl,
      openDeck: () => (props.onRequestOpen(), openDeck()),
      openSop: (summarize) => (props.onRequestOpen(), openSop(summarize)),
      focusTab: (id) => tabsRef.current.some((t) => t.id === id) && (props.onRequestOpen(), setActive(id))
    }),
    [openIm, openUrl, openDeck, openSop, props]
  )

  // Commands from the agent's browser tools.
  useEffect(
    () =>
      window.wren.browser.onCommand((c) => {
        try {
          if (c.op === 'open') return window.wren.browser.commandResult(c.reqId, true, openUrl(c.url, c.newTab))
          if (c.op === 'switch') {
            if (!tabsRef.current.some((t) => t.id === c.tabId)) throw new Error(`No tab ${c.tabId}`)
            props.onRequestOpen()
            setActive(c.tabId)
          }
          if (c.op === 'close') close(c.tabId)
          window.wren.browser.commandResult(c.reqId, true, null)
        } catch (e) {
          window.wren.browser.commandResult(c.reqId, false, String((e as Error).message))
        }
      }),
    [openUrl, close, props]
  )

  // Tell the main process which tabs exist and which one is active.
  useEffect(() => {
    const info: BrowserTabInfo[] = tabs.map((t) => ({ id: t.id, kind: t.kind, url: t.url, title: t.title, active: t.id === active, extensionId: t.extensionId }))
    void window.wren.browser.reportTabs(info)
    void window.wren.browser.activate(active)
    const cur = tabs.find((t) => t.id === active)
    if (cur?.kind === 'im') props.onActiveImTab(cur.id)
  }, [tabs, active])

  useEffect(() => {
    // The last IM tab closed: nothing to read any more.
    if (!tabs.some((t) => t.kind === 'im')) props.onActiveImTab(null)
  }, [tabs])

  const activeTab = tabs.find((t) => t.id === active)
  const extOf = (t: Tab): ImExtension | undefined => props.imExtensions.find((e) => e.id === t.extensionId)

  return (
    <aside className={`panel ${props.expanded ? 'full' : ''}`}>
      <div className="panel-tabs drag">
        {props.expanded && (
          <button className="chat-tab" onClick={props.onToggleExpand} title="回到对话">
            <IconChat size={15} />
            <span>聊天</span>
            <IconChevronRight size={14} />
          </button>
        )}
        <div className="tab-strip">
          {tabs.map((t) => {
            const ext = extOf(t)
            return (
              <div
                key={t.id}
                className={`tab ${t.id === active ? 'active' : ''}`}
                onMouseDown={(e) => e.button === 0 && setActive(t.id)}
                onAuxClick={(e) => e.button === 1 && close(t.id)}
                title={t.url || t.title}
              >
                {t.kind === 'im' && ext ? (
                  <span className="tab-glyph" style={{ background: ext.color }}>
                    {ext.glyph}
                  </span>
                ) : t.favicon ? (
                  <img className="tab-favicon" src={t.favicon} />
                ) : t.kind === 'new' ? (
                  <IconPlus size={13} />
                ) : t.kind === 'deck' ? (
                  <IconPage size={13} />
                ) : t.kind === 'sop' ? (
                  <IconSparkle size={13} />
                ) : (
                  <IconGlobe size={13} />
                )}
                <span className="tab-title">{t.title || t.url || '新标签页'}</span>
                <button
                  className="tab-x"
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    close(t.id)
                  }}
                  title="关闭标签页"
                >
                  <IconX size={12} />
                </button>
              </div>
            )
          })}
          <button
            className="icon tiny new-tab"
            title="新标签页"
            onClick={() => {
              const t = NEW_TAB()
              setTabs((ts) => [...ts, t])
              setActive(t.id)
            }}
          >
            <IconPlus size={15} />
          </button>
        </div>
        {props.expanded ? (
          <button className="pill-btn" onClick={props.onToggleExpand} title="还原成侧栏">
            <IconCollapse size={14} />
            退出全屏视图
          </button>
        ) : (
          <>
            <button className="icon" title="全屏视图" onClick={props.onToggleExpand}>
              <IconExpand size={16} />
            </button>
            <button className="icon" title="收起面板（⌘\）" onClick={props.onClose}>
              <IconPanelRight size={17} />
            </button>
          </>
        )}
      </div>

      <div className="panel-body">
        {tabs.map((t) => {
          const isActive = t.id === active
          if (t.kind === 'new')
            return (
              <NewTabPage
                key={t.id}
                hidden={!isActive}
                imExtensions={props.imExtensions}
                onOpen={(u) => openUrl(u)}
                onOpenIm={openIm}
                onManageIm={props.onManageIm}
                onOpenDeck={openDeck}
                onOpenSop={() => openSop(false)}
              />
            )
          if (t.kind === 'deck')
            return (
              <div key={t.id} className={`panel-page ${isActive ? '' : 'hidden'}`}>
                <DeckPanel onSummarize={props.conv ? () => openSop(true) : undefined} />
              </div>
            )
          if (t.kind === 'sop')
            return (
              <div key={t.id} className={`panel-page ${isActive ? '' : 'hidden'}`}>
                <SopPanel conv={props.conv} request={sopRequest} onUse={props.onUseSop} />
              </div>
            )
          if (t.kind === 'web')
            return (
              <WebTab
                key={t.id}
                tab={t}
                hidden={!isActive}
                onUpdate={(p) => update(t.id, p)}
                onAttach={props.onAttach}
                onAsk={() => window.dispatchEvent(new CustomEvent(props.expanded ? 'wren:float-focus' : 'wren:composer-focus'))}
              />
            )
          return (
            <ImTab
              key={t.id}
              tab={t}
              hidden={!isActive}
              ext={extOf(t)}
              snapshot={props.imSnapshots[t.id] ?? props.imStates[t.id]?.snapshot ?? null}
              state={props.imStates[t.id]}
              suggestions={props.suggestions[t.id]}
              onUpdate={(p) => update(t.id, p)}
              onUseChat={() => props.onUseChat(t.id)}
            />
          )
        })}
      </div>
      {props.expanded && (activeTab?.kind === 'web' || activeTab?.kind === 'new') && (
        <FloatAsk peek={props.peek} onAsk={props.onAsk} onStop={props.onStop} onOpenChat={props.onToggleExpand} />
      )}
    </aside>
  )
})

export interface AskPeek {
  running: boolean
  /** The newest reply's text, streaming or done. */
  reply: string
  /** What's waiting to go with the next message (pages, picked elements…). */
  pending: string[]
}

/** The "使用 Wren 工作" box floating over a page in the full-screen view, as in the ChatGPT app. */
function FloatAsk(props: { peek: AskPeek; onAsk: (text: string) => void; onStop: () => void; onOpenChat: () => void }): React.JSX.Element {
  const [text, setText] = useState('')
  const [asked, setAsked] = useState('')
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const { running, reply, pending } = props.peek

  useEffect(() => {
    const focus = (): void => box.current?.focus()
    window.addEventListener('wren:float-focus', focus)
    return () => window.removeEventListener('wren:float-focus', focus)
  }, [])
  useEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`
  }, [text])

  const submit = (): void => {
    const v = text.trim()
    if (!v || running) return
    props.onAsk(v)
    setAsked(v)
    setOpen(true)
    setText('')
  }

  return (
    <div className="float-ask">
      {open && asked && (
        <div className="float-peek">
          <div className="float-peek-head">
            <span className="float-peek-q">{asked}</span>
            <button className="icon tiny" onClick={() => setOpen(false)} title="收起">
              <IconX size={13} />
            </button>
          </div>
          <div className="float-peek-body">{reply || (running ? <span className="muted">Wren 正在处理…</span> : <span className="muted">没有文字回复</span>)}</div>
          <button className="link" onClick={props.onOpenChat}>
            在对话里查看
          </button>
        </div>
      )}
      <div className="float-box">
        {pending.length > 0 && (
          <div className="float-pending" title={pending.join('\n')}>
            <IconPage size={13} />
            会带上 {pending.length > 1 ? `${pending.length} 个附件` : pending[0]}
          </div>
        )}
        <div className="float-row">
          <textarea
            ref={box}
            rows={1}
            value={text}
            placeholder="使用 Wren 工作"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit()
              }
            }}
          />
          {running ? (
            <button className="float-send stop" onClick={props.onStop} title="停止">
              <IconStop size={14} />
            </button>
          ) : (
            <button className="float-send" disabled={!text.trim()} onClick={submit} title="发送（Enter）">
              <IconArrowUp size={16} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

const QUICK_SITES = [
  { title: 'Google', url: 'https://www.google.com', glyph: 'G', color: '#4c8bf5' },
  { title: 'GitHub', url: 'https://github.com', glyph: 'GH', color: '#24292f' },
  { title: 'Gmail', url: 'https://mail.google.com', glyph: 'M', color: '#d9473b' },
  { title: '日历', url: 'https://calendar.google.com', glyph: '31', color: '#2f7be5' }
]

function NewTabPage(props: {
  hidden: boolean
  imExtensions: ImExtension[]
  onOpen: (url: string) => void
  onOpenIm: (e: ImExtension) => void
  onManageIm: () => void
  onOpenDeck: () => void
  onOpenSop: () => void
}): React.JSX.Element {
  const [q, setQ] = useState('')
  const [recent, setRecent] = useState<BrowserHistoryEntry[]>([])
  const [hits, setHits] = useState<BrowserHistoryEntry[]>([])
  const [menu, setMenu] = useState(false)

  useEffect(() => {
    if (!props.hidden) void window.wren.browser.history().then(setRecent)
  }, [props.hidden])
  useEffect(() => {
    const v = q.trim()
    if (!v) return setHits([])
    const h = setTimeout(() => void window.wren.browser.history(v).then(setHits), 80)
    return () => clearTimeout(h)
  }, [q])

  const ims = props.imExtensions.filter((e) => e.enabled)
  return (
    <div className={`newtab ${props.hidden ? 'hidden' : ''}`}>
      <div className="newtab-inner">
        <div className="newtab-search">
          <IconSearch size={17} />
          <input
            value={q}
            placeholder="搜索或输入网址"
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && q.trim() && !e.nativeEvent.isComposing) props.onOpen(q)
            }}
          />
          {hits.length > 0 && (
            <div className="newtab-hits">
              {hits.map((h) => (
                <button key={h.url} onClick={() => props.onOpen(h.url)}>
                  {h.favicon ? <img src={h.favicon} /> : <IconGlobe size={14} />}
                  <span>{h.title || h.url}</span>
                  <span className="muted">{new URL(h.url).host}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="newtab-section">
          <div className="newtab-head">
            <span>打开</span>
            <div className="menu-anchor">
              <button className="icon tiny" onClick={() => setMenu(!menu)} title="更多">
                <IconMore size={16} />
              </button>
              {menu && (
                <div className="menu right" onMouseLeave={() => setMenu(false)}>
                  <button
                    onClick={() => {
                      setMenu(false)
                      props.onManageIm()
                    }}
                  >
                    管理 IM 扩展
                  </button>
                  <button
                    onClick={() => {
                      setMenu(false)
                      void window.wren.browser.clearHistory().then(() => setRecent([]))
                    }}
                  >
                    清除浏览记录
                  </button>
                </div>
              )}
            </div>
          </div>
          <div className="tiles">
            {ims.map((e) => (
              <button key={e.id} className="tile" onClick={() => props.onOpenIm(e)}>
                <span className="tile-icon" style={{ background: e.color }}>
                  {e.glyph}
                </span>
                <span className="tile-label">{e.name}</span>
              </button>
            ))}
            {QUICK_SITES.map((s) => (
              <button key={s.url} className="tile" onClick={() => props.onOpen(s.url)}>
                <span className="tile-icon" style={{ background: s.color }}>
                  {s.glyph}
                </span>
                <span className="tile-label">{s.title}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="newtab-section">
          <div className="newtab-head">
            <span>{recent.length ? '最近访问' : '推荐'}</span>
          </div>
          <button className="rec" onClick={props.onOpenDeck}>
            <span className="rec-icon">
              <IconPage size={16} />
            </span>
            <span className="rec-text">
              <span>更新 PPT 指标页</span>
              <span className="muted">按数据重算一页 PPT 的数字，标出处、做校验，另存成新文件</span>
            </span>
          </button>
          <button className="rec" onClick={props.onOpenSop}>
            <span className="rec-icon">
              <IconSparkle size={16} />
            </span>
            <span className="rec-text">
              <span>我的 SOP</span>
              <span className="muted">把做完的事总结成步骤，下次照着做</span>
            </span>
          </button>
          {recent.length === 0 && (
            <button className="rec" onClick={() => ims[0] && props.onOpenIm(ims[0])} disabled={!ims[0]}>
              <span className="rec-icon">
                <IconSparkle size={16} />
              </span>
              <span className="rec-text">
                <span>在右侧打开聊天应用</span>
                <span className="muted">登录后，Wren 能读当前聊天，帮你写回复并放进输入框</span>
              </span>
            </button>
          )}
          {recent.slice(0, 8).map((h) => (
            <button key={h.url} className="rec" onClick={() => props.onOpen(h.url)}>
              <span className="rec-icon plain">{h.favicon ? <img src={h.favicon} /> : <IconGlobe size={16} />}</span>
              <span className="rec-text">
                <span>{h.title || h.url}</span>
                <span className="muted">{safeHost(h.url)}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

/** What the address pill shows while not editing: the host and path, without the scheme. */
export function prettyUrl(u: string): string {
  if (!u || u === 'about:blank') return ''
  try {
    const x = new URL(u)
    if (!/^https?:$/.test(x.protocol)) return u
    const host = x.host.replace(/^www\./, '')
    const path = x.pathname === '/' ? '' : decodeURIComponent(x.pathname)
    return host + path
  } catch {
    return u
  }
}

function safeHost(u: string): string {
  try {
    return new URL(u).host
  } catch {
    return u
  }
}

/** Wires a <webview> to the main process once it is ready, and keeps the tab title in sync. */
function useWebview(
  tab: Tab,
  kind: 'web' | 'im',
  onUpdate: (p: Partial<Tab>) => void,
  extra?: (wv: WebviewTag) => () => void
): { ref: React.RefObject<WebviewTag | null>; loading: boolean; canBack: boolean; canFwd: boolean; error: string; setError: (s: string) => void } {
  const ref = useRef<WebviewTag | null>(null)
  const [loading, setLoading] = useState(false)
  const [canBack, setCanBack] = useState(false)
  const [canFwd, setCanFwd] = useState(false)
  const [error, setError] = useState('')
  const onUpdateRef = useRef(onUpdate)
  onUpdateRef.current = onUpdate

  useEffect(() => {
    const wv = ref.current
    if (!wv) return
    let attached = false
    const sync = (): void => {
      try {
        setCanBack(wv.canGoBack())
        setCanFwd(wv.canGoForward())
        const url = wv.getURL()
        onUpdateRef.current(kind === 'im' ? { url } : { url, title: wv.getTitle() || url })
      } catch {
        /* not ready */
      }
    }
    const onReady = (): void => {
      if (!attached) {
        attached = true
        void window.wren.browser.attach(tab.id, wv.getWebContentsId(), kind, tab.extensionId)
      }
      sync()
    }
    const onStart = (): void => {
      setLoading(true)
      setError('')
    }
    const onStop = (): void => {
      setLoading(false)
      sync()
    }
    const onFail = (e: Event): void => {
      const ev = e as unknown as { errorCode: number; errorDescription: string; isMainFrame: boolean }
      if (ev.isMainFrame && ev.errorCode !== -3) setError(`打不开这个页面：${ev.errorDescription}`)
    }
    const onTitle = (e: Event): void => {
      if (kind === 'web') onUpdateRef.current({ title: (e as unknown as { title: string }).title })
    }
    const onFavicon = (e: Event): void => {
      const f = (e as unknown as { favicons: string[] }).favicons.find((x) => /^https:/.test(x))
      if (f && kind === 'web') onUpdateRef.current({ favicon: f })
    }
    const evs: Array<[string, (e: Event) => void]> = [
      ['dom-ready', onReady],
      ['did-start-loading', onStart],
      ['did-stop-loading', onStop],
      ['did-navigate', sync],
      ['did-navigate-in-page', sync],
      ['did-fail-load', onFail],
      ['page-title-updated', onTitle],
      ['page-favicon-updated', onFavicon]
    ]
    for (const [n, h] of evs) wv.addEventListener(n, h)
    const off = extra?.(wv)
    return () => {
      for (const [n, h] of evs) wv.removeEventListener(n, h)
      off?.()
      void window.wren.browser.detach(tab.id)
    }
  }, [])

  return { ref, loading, canBack, canFwd, error, setError }
}

function WebTab(props: { tab: Tab; hidden: boolean; onUpdate: (p: Partial<Tab>) => void; onAttach: (a: Attachment) => void; onAsk: () => void }): React.JSX.Element {
  const { tab } = props
  const w = useWebview(tab, 'web', props.onUpdate)
  const [input, setInput] = useState(tab.url)
  const [editing, setEditing] = useState(false)
  const [picking, setPicking] = useState(false)
  const [src] = useState(tab.src)

  useEffect(() => {
    if (!editing) setInput(tab.url)
  }, [tab.url, editing])

  const pick = async (): Promise<void> => {
    if (picking) {
      await window.wren.browser.cancelPick()
      return setPicking(false)
    }
    void window.wren.browser.activate(tab.id)
    setPicking(true)
    try {
      const a = await window.wren.browser.pick()
      if (a) props.onAttach(a)
    } catch (e) {
      w.setError(String((e as Error).message))
    } finally {
      setPicking(false)
    }
  }

  const attachPage = async (): Promise<void> => {
    try {
      void window.wren.browser.activate(tab.id)
      props.onAttach(await window.wren.browser.pageAttachment())
    } catch (e) {
      w.setError(String((e as Error).message))
    }
  }

  return (
    <div className={`tabpane ${props.hidden ? 'hidden' : ''}`}>
      <div className="nav-row web-row">
        <div className="nav-group">
          <button className="icon" disabled={!w.canBack} onClick={() => w.ref.current?.goBack()} title="后退">
            <IconChevronLeft size={17} />
          </button>
          <button className="icon" disabled={!w.canFwd} onClick={() => w.ref.current?.goForward()} title="前进">
            <IconChevronRight size={17} />
          </button>
          <span className="nav-sep" />
          <button className="icon" onClick={() => (w.loading ? w.ref.current?.stop() : w.ref.current?.reload())} title={w.loading ? '停止' : '刷新'}>
            {w.loading ? <IconX size={15} /> : <IconReload size={15} />}
          </button>
        </div>
        <button
          className="pill-btn ask-btn"
          onClick={() => void attachPage().then(props.onAsk)}
          title="把这一页带进对话，再问 Wren"
        >
          <IconSparkle size={14} />
          问 Wren
        </button>
        <div className={`url-pill ${editing ? 'editing' : ''}`}>
          <button className={`icon tiny ${picking ? 'on' : ''}`} onClick={() => void pick()} title={picking ? '点选页面元素…（Esc 取消）' : '选取元素，附加到对话'}>
            <IconTarget size={15} />
          </button>
          <input
            className="url"
            value={editing ? input : prettyUrl(tab.url)}
            spellCheck={false}
            placeholder="搜索或输入网址"
            onFocus={(e) => {
              setEditing(true)
              setInput(tab.url)
              const el = e.target
              requestAnimationFrame(() => el.select())
            }}
            onBlur={() => setEditing(false)}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && input.trim() && !e.nativeEvent.isComposing) {
                void w.ref.current?.loadURL(toUrl(input))
                ;(e.target as HTMLInputElement).blur()
              }
              if (e.key === 'Escape') {
                setInput(tab.url)
                ;(e.target as HTMLInputElement).blur()
              }
            }}
          />
          <button className="icon tiny" disabled={!/^https?:/.test(tab.url)} onClick={() => void window.wren.browser.openExternal(tab.url)} title="在默认浏览器中打开">
            <IconOpenOut size={14} />
          </button>
        </div>
        <button className="icon" onClick={() => void attachPage()} title="附加整页到对话">
          <IconPage size={16} />
        </button>
      </div>
      {w.loading && <div className="loadbar" />}
      {w.error && <div className="panel-error">{w.error}</div>}
      <webview ref={w.ref as React.Ref<never>} className="webview" src={src} partition="persist:wren-browser" />
    </div>
  )
}

function ImTab(props: {
  tab: Tab
  hidden: boolean
  ext?: ImExtension
  snapshot: ImSnapshot | null
  state?: ImTabState
  suggestions?: ImSuggestions
  onUpdate: (p: Partial<Tab>) => void
  onUseChat: () => void
}): React.JSX.Element {
  const { tab, snapshot, suggestions } = props
  const w = useWebview(tab, 'im', props.onUpdate)
  const [src] = useState(tab.src)
  const [inserted, setInserted] = useState<string>('')
  const [err, setErr] = useState('')
  const [mode, setMode] = useState<'suggest' | 'grounded'>('suggest')
  const auto = !!props.state?.autoSuggest
  const assist = useAssistSize(mode)

  useEffect(() => {
    props.onUpdate({ title: snapshot?.chatTitle ? `${props.ext?.name ?? ''} · ${snapshot.chatTitle}` : (props.ext?.name ?? tab.title) })
  }, [snapshot?.chatTitle, props.ext?.name])

  const insert = async (text: string): Promise<void> => {
    setErr('')
    try {
      await window.wren.im.insert(text, { tabId: tab.id })
      setInserted(text)
      setTimeout(() => setInserted(''), 1800)
    } catch (e) {
      setErr(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }

  const n = snapshot?.messages.length ?? 0
  const status = !snapshot
    ? '等待聊天页面加载…'
    : snapshot.error
      ? `读取出错：${snapshot.error}`
      : n === 0
        ? '还没读到消息：打开一个聊天'
        : `正在读：${snapshot.chatTitle || '当前聊天'} · ${n} 条消息`

  return (
    <div ref={assist.paneRef} className={`tabpane ${props.hidden ? 'hidden' : ''}`}>
      <div className="nav-row im-row">
        <button className="icon" disabled={!w.canBack} onClick={() => w.ref.current?.goBack()} title="后退">
          <IconChevronLeft size={17} />
        </button>
        <button className="icon" onClick={() => w.ref.current?.reload()} title="刷新">
          <IconReload size={15} />
        </button>
        <span className={`im-live ${n ? 'on' : ''}`} title="Wren 只读当前打开的聊天，不会替你发送">
          <span className="live-dot" />
          {status}
        </span>
      </div>
      {w.error && <div className="panel-error">{w.error}</div>}
      <webview ref={w.ref as React.Ref<never>} className="webview" src={src} partition="persist:wren-im" />

      <div className={`assist ${assist.collapsed ? 'collapsed' : ''}`} style={assist.collapsed ? undefined : { height: assist.height }}>
        <div
          className="assist-grip"
          role="separator"
          aria-orientation="horizontal"
          aria-label="调整回复区高度"
          tabIndex={0}
          title="上下拖动调整高度，双击还原"
          onPointerDown={assist.startDrag}
          onDoubleClick={assist.reset}
          onKeyDown={assist.onKey}
        >
          <span />
        </div>
        <div className="assist-head">
          <IconSparkle size={15} />
          <div className="seg" role="tablist">
            <button role="tab" className={mode === 'suggest' ? 'on' : ''} onClick={() => setMode('suggest')}>
              回复建议
            </button>
            <button role="tab" className={mode === 'grounded' ? 'on' : ''} onClick={() => setMode('grounded')} title="每句标出依据，插入前先核对会话">
              有据回复
            </button>
          </div>
          {mode === 'suggest' && (
            <label className="switch" title="对方发来新消息时自动给出回复建议">
              <input type="checkbox" checked={auto} onChange={(e) => void window.wren.im.setAutoSuggest(tab.id, e.target.checked)} />
              <span />
              自动
            </label>
          )}
          <span className="spacer" />
          {mode === 'suggest' && (
            <button className="btn small" disabled={!n} onClick={() => void window.wren.im.suggest(tab.id)}>
              建议回复
            </button>
          )}
          <button className="btn small" disabled={!n} onClick={props.onUseChat} title="把这段聊天带进中间的对话，问 Wren 怎么回">
            问 Wren
          </button>
          <button className={`icon tiny assist-fold ${assist.collapsed ? 'up' : ''}`} onClick={assist.toggle} title={assist.collapsed ? '展开' : '收起'}>
            <IconChevronDown size={15} />
          </button>
        </div>
        {!assist.collapsed && (
        <div className="assist-body">
        {mode === 'grounded' && <GroundedPanel tabId={tab.id} chatTitle={snapshot?.chatTitle ?? ''} hasMessages={!!n} />}
        {mode === 'suggest' && (
        <>
        {suggestions?.pending && <div className="assist-note">正在想怎么回 “{suggestions.forText.slice(0, 40)}”…</div>}
        {suggestions?.error && <div className="assist-note bad">{suggestions.error}</div>}
        {err && <div className="assist-note bad">{err}</div>}
        {!!suggestions?.suggestions.length && (
          <div className="suggestions">
            {suggestions.suggestions.map((s, i) => (
              <button key={i} className="suggestion" onClick={() => void insert(s)} title="放进输入框（不会发送）">
                <span>{s}</span>
                <span className="suggestion-act">{inserted === s ? '已放入' : <IconInsert size={14} />}</span>
              </button>
            ))}
          </div>
        )}
        {!suggestions?.pending && !suggestions?.error && !suggestions?.suggestions.length && (
          <div className="assist-empty">{n ? '点“建议回复”，或打开“自动”，对方一来消息就给出 1 到 3 条建议。' : '打开一个聊天后，这里会给出回复建议。'}</div>
        )}
        </>
        )}
        </div>
        )}
      </div>
    </div>
  )
}

const ASSIST_MIN = 96
const ASSIST_KEEP = 140 // room left for the chat page above

/** Height of the reply area under a chat page: dragged by its grip, remembered per mode. */
function useAssistSize(mode: 'suggest' | 'grounded'): {
  paneRef: React.RefObject<HTMLDivElement | null>
  height: number
  collapsed: boolean
  startDrag: (e: React.PointerEvent) => void
  reset: () => void
  toggle: () => void
  onKey: (e: React.KeyboardEvent) => void
} {
  const paneRef = useRef<HTMLDivElement | null>(null)
  const [paneH, setPaneH] = useState(800)
  const [saved, setSaved] = useState<Record<string, number>>(() => ({
    suggest: Number(localStorage.getItem('wren.assistH.suggest')) || 0,
    grounded: Number(localStorage.getItem('wren.assistH.grounded')) || 0
  }))
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('wren.assistCollapsed') === '1')

  useEffect(() => {
    const el = paneRef.current
    if (!el) return
    const ro = new ResizeObserver(() => el.clientHeight && setPaneH(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const clamp = (h: number): number => Math.round(Math.max(ASSIST_MIN, Math.min(h, paneH - ASSIST_KEEP)))
  const fallback = mode === 'grounded' ? paneH * 0.55 : 230
  const height = clamp(saved[mode] || fallback)

  const store = (h: number): void => {
    setSaved((s) => ({ ...s, [mode]: h }))
    if (h) localStorage.setItem(`wren.assistH.${mode}`, String(h))
    else localStorage.removeItem(`wren.assistH.${mode}`)
  }
  const fold = (on: boolean): void => {
    setCollapsed(on)
    localStorage.setItem('wren.assistCollapsed', on ? '1' : '0')
  }

  const startDrag = (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    e.preventDefault()
    const startY = e.clientY
    const startH = collapsed ? ASSIST_MIN : height
    if (collapsed) fold(false)
    let last = startH
    // A sheet over the whole window keeps the pointer while it crosses the chat page (a webview
    // would otherwise swallow the moves and the release).
    const sheet = document.createElement('div')
    sheet.className = 'drag-sheet row'
    document.body.appendChild(sheet)
    document.body.classList.add('resizing-row')
    const move = (ev: MouseEvent): void => {
      last = clamp(startH + startY - ev.clientY)
      setSaved((s) => ({ ...s, [mode]: last }))
    }
    const up = (): void => {
      document.body.classList.remove('resizing-row')
      sheet.remove()
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      window.removeEventListener('blur', up)
      store(last)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    window.addEventListener('blur', up)
  }

  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    if (collapsed) fold(false)
    store(clamp(height + (e.key === 'ArrowUp' ? 32 : -32)))
  }

  return {
    paneRef,
    height,
    collapsed,
    startDrag,
    reset: () => {
      fold(false)
      store(0)
    },
    toggle: () => fold(!collapsed),
    onKey
  }
}
